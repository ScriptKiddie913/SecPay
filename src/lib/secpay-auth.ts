import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin, isSupabaseAdminConfigured } from "./supabase-admin";

export const SECPAY_SESSION_COOKIE = "secpay_admin_session";
const SESSION_TTL_SECONDS = 60 * 60 * 12; // 12 hours
const RATE_WINDOW_MS = 15 * 60_000;
const MAX_IP_ATTEMPTS = 10;
const MAX_USER_ATTEMPTS = 5;

const fallbackAttempts = new Map<string, { count: number; resetAt: number }>();

function pruneFallbackMap() {
  if (fallbackAttempts.size <= 500) return;
  const now = Date.now();
  for (const [k, v] of fallbackAttempts.entries()) {
    if (v.resetAt <= now) fallbackAttempts.delete(k);
  }
}

export function getTrustedClientIp(req: NextRequest): string {
  const vercelIp = req.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim();
  if (vercelIp) return vercelIp;
  const cfIp = req.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;
  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  const xff = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return xff || "unknown";
}

export function verifySameOrigin(req: NextRequest): { ok: true } | { ok: false; response: NextResponse } {
  const host = (req.headers.get("x-forwarded-host") || req.headers.get("host") || "").split(",")[0]?.trim().toLowerCase();
  if (!host) return { ok: true };

  const origin = req.headers.get("origin");
  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      if (originHost !== host) {
        return {
          ok: false,
          response: NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 }),
        };
      }
      return { ok: true };
    } catch {
      return {
        ok: false,
        response: NextResponse.json({ error: "Invalid Origin header." }, { status: 403 }),
      };
    }
  }

  const referer = req.headers.get("referer");
  if (referer) {
    try {
      const refHost = new URL(referer).host.toLowerCase();
      if (refHost !== host) {
        return {
          ok: false,
          response: NextResponse.json({ error: "Cross-origin referer rejected." }, { status: 403 }),
        };
      }
    } catch {
      return {
        ok: false,
        response: NextResponse.json({ error: "Invalid Referer header." }, { status: 403 }),
      };
    }
  }

  return { ok: true };
}

async function checkRateBucket(key: string, maxAttempts: number): Promise<boolean> {
  const now = Date.now();
  if (isSupabaseAdminConfigured()) {
    try {
      const db = getSupabaseAdmin();
      const { data: row } = await db
        .from("secpay_login_attempts")
        .select("attempt_count, window_reset_at")
        .eq("attempt_key", key)
        .maybeSingle();

      const resetAtMs = row?.window_reset_at ? new Date(row.window_reset_at).getTime() : 0;
      if (!row || resetAtMs <= now) {
        await db.from("secpay_login_attempts").upsert(
          {
            attempt_key: key,
            attempt_count: 1,
            window_reset_at: new Date(now + RATE_WINDOW_MS).toISOString(),
            updated_at: new Date().toISOString(),
          },
          { onConflict: "attempt_key" }
        );
        return true;
      }

      if (row.attempt_count >= maxAttempts) return false;

      await db
        .from("secpay_login_attempts")
        .update({
          attempt_count: row.attempt_count + 1,
          updated_at: new Date().toISOString(),
        })
        .eq("attempt_key", key);
      return true;
    } catch {
      // fall through to bounded memory fallback
    }
  }

  pruneFallbackMap();
  const entry = fallbackAttempts.get(key);
  if (!entry || entry.resetAt <= now) {
    fallbackAttempts.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return true;
  }
  if (entry.count >= maxAttempts) return false;
  entry.count += 1;
  return true;
}

export async function checkLoginRateLimit(ip: string, username: string): Promise<boolean> {
  const ipOk = await checkRateBucket(`ip:${ip}`, MAX_IP_ATTEMPTS);
  if (!ipOk) return false;
  const userNorm = username.trim().toLowerCase() || "unknown";
  return checkRateBucket(`user:${userNorm}`, MAX_USER_ATTEMPTS);
}

export async function clearLoginRateLimit(ip: string, username: string): Promise<void> {
  const userNorm = username.trim().toLowerCase() || "unknown";
  fallbackAttempts.delete(`ip:${ip}`);
  fallbackAttempts.delete(`user:${userNorm}`);
  if (isSupabaseAdminConfigured()) {
    try {
      const db = getSupabaseAdmin();
      await db.from("secpay_login_attempts").delete().in("attempt_key", [`ip:${ip}`, `user:${userNorm}`]);
    } catch {
      // non-fatal
    }
  }
}

export function isAdminAuthConfigured(): boolean {
  const user = (process.env.SECPAY_ADMIN_USERNAME || "").trim();
  const passHash = (process.env.SECPAY_ADMIN_PASSWORD_HASH || "").trim();
  const passPlain = (process.env.SECPAY_ADMIN_PASSWORD || "").trim();
  const secret = (process.env.SECPAY_SESSION_SECRET || "").trim();
  const hasPass =
    (passHash.startsWith("scrypt$") && passHash.split("$").length === 3) ||
    (Boolean(passPlain) && !passPlain.includes("replace-with"));
  return Boolean(user && hasPass && secret && secret.length >= 16 && !secret.includes("replace-with"));
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const hashA = crypto.createHash("sha256").update(a, "utf8").digest();
  const hashB = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function verifyScryptHash(password: string, storedHash: string): boolean {
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, saltHex, expectedHex] = parts;
  if (!saltHex || !expectedHex) return false;
  try {
    const derived = crypto.scryptSync(password, saltHex, 64);
    const expected = Buffer.from(expectedHex, "hex");
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function verifyEnvAdminCredentials(username: string, password: string): boolean {
  if (!isAdminAuthConfigured()) return false;
  const expectedUser = (process.env.SECPAY_ADMIN_USERNAME || "").trim();
  if (!timingSafeEqualStr(username.trim(), expectedUser)) return false;

  const passHash = (process.env.SECPAY_ADMIN_PASSWORD_HASH || "").trim();
  if (passHash.startsWith("scrypt$")) {
    return verifyScryptHash(password, passHash);
  }

  const expectedPass = (process.env.SECPAY_ADMIN_PASSWORD || "").trim();
  return timingSafeEqualStr(password, expectedPass);
}

function signSessionPayload(payloadB64: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(payloadB64, "utf8").digest("base64url");
}

export function createAdminSessionToken(username: string): string {
  const secret = (process.env.SECPAY_SESSION_SECRET || "").trim();
  const payload = {
    sub: username,
    role: "admin",
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS,
    jti: crypto.randomBytes(16).toString("hex"),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = signSessionPayload(payloadB64, secret);
  return `${payloadB64}.${sig}`;
}

export function verifyAdminSessionToken(
  token: string | undefined | null
): { valid: boolean; username?: string; jti?: string; exp?: number } {
  if (!token || !isAdminAuthConfigured()) return { valid: false };
  const parts = token.split(".");
  if (parts.length !== 2) return { valid: false };
  const [payloadB64, sig] = parts;
  const secret = (process.env.SECPAY_SESSION_SECRET || "").trim();
  const expectedSig = signSessionPayload(payloadB64, secret);
  if (!timingSafeEqualStr(sig, expectedSig)) return { valid: false };

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as {
      sub?: string;
      exp?: number;
      role?: string;
      jti?: string;
    };
    if (!parsed.sub || parsed.role !== "admin" || !parsed.exp || !parsed.jti) return { valid: false };
    if (parsed.exp < Math.floor(Date.now() / 1000)) return { valid: false };
    return { valid: true, username: parsed.sub, jti: parsed.jti, exp: parsed.exp };
  } catch {
    return { valid: false };
  }
}

export async function revokeSessionToken(token: string | undefined | null): Promise<void> {
  const parsed = verifyAdminSessionToken(token);
  if (!parsed.valid || !parsed.jti || !parsed.exp || !isSupabaseAdminConfigured()) return;
  try {
    const db = getSupabaseAdmin();
    await db.from("secpay_revoked_sessions").upsert(
      {
        jti: parsed.jti,
        expires_at: new Date(parsed.exp * 1000).toISOString(),
      },
      { onConflict: "jti" }
    );
  } catch {
    // non-fatal
  }
}

export async function requireSecPayAdmin(
  req: NextRequest
): Promise<{ ok: true; username: string } | { ok: false; response: NextResponse }> {
  if (!isAdminAuthConfigured()) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Admin auth env vars (SECPAY_ADMIN_USERNAME, SECPAY_ADMIN_PASSWORD_HASH or SECPAY_ADMIN_PASSWORD, SECPAY_SESSION_SECRET) not configured." },
        { status: 503 }
      ),
    };
  }
  const cookieVal = req.cookies.get(SECPAY_SESSION_COOKIE)?.value;
  const check = verifyAdminSessionToken(cookieVal);
  if (!check.valid || !check.username || !check.jti) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Unauthorized. Admin sign-in required." }, { status: 401 }),
    };
  }

  if (isSupabaseAdminConfigured()) {
    try {
      const db = getSupabaseAdmin();
      const { data: revoked } = await db
        .from("secpay_revoked_sessions")
        .select("jti")
        .eq("jti", check.jti)
        .maybeSingle();
      if (revoked) {
        return {
          ok: false,
          response: NextResponse.json({ error: "Session has been revoked. Please sign in again." }, { status: 401 }),
        };
      }
    } catch {
      // allow if revocation table is unreachable
    }
  }

  return { ok: true, username: check.username };
}

export function attachSessionCookie(res: NextResponse, token: string): void {
  res.cookies.set(SECPAY_SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
}

export function clearSessionCookie(res: NextResponse): void {
  res.cookies.set(SECPAY_SESSION_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
}
