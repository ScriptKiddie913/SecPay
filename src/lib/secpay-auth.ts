import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

export const SECPAY_SESSION_COOKIE = "secpay_admin_session";
const SESSION_TTL_SECONDS = 60 * 60 * 12; // 12 hours

const loginAttempts = new Map<string, { count: number; resetAt: number }>();

export function getClientIp(req: NextRequest): string {
  const fwd = req.headers.get("x-forwarded-for") || "";
  return fwd.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "unknown";
}

export function checkLoginRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || entry.resetAt <= now) {
    loginAttempts.set(ip, { count: 1, resetAt: now + 15 * 60_000 });
    return true;
  }
  if (entry.count >= 10) return false;
  entry.count += 1;
  return true;
}

export function isAdminAuthConfigured(): boolean {
  const user = (process.env.SECPAY_ADMIN_USERNAME || "").trim();
  const pass = (process.env.SECPAY_ADMIN_PASSWORD || "").trim();
  const secret = (process.env.SECPAY_SESSION_SECRET || "").trim();
  return Boolean(
    user &&
      pass &&
      secret &&
      secret.length >= 16 &&
      !pass.includes("replace-with") &&
      !secret.includes("replace-with")
  );
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const hashA = crypto.createHash("sha256").update(a, "utf8").digest();
  const hashB = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function verifyEnvAdminCredentials(username: string, password: string): boolean {
  if (!isAdminAuthConfigured()) return false;
  const expectedUser = (process.env.SECPAY_ADMIN_USERNAME || "").trim();
  const expectedPass = (process.env.SECPAY_ADMIN_PASSWORD || "").trim();
  return timingSafeEqualStr(username.trim(), expectedUser) && timingSafeEqualStr(password, expectedPass);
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
    jti: crypto.randomBytes(12).toString("hex"),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = signSessionPayload(payloadB64, secret);
  return `${payloadB64}.${sig}`;
}

export function verifyAdminSessionToken(token: string | undefined | null): { valid: boolean; username?: string } {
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
    };
    if (!parsed.sub || parsed.role !== "admin" || !parsed.exp) return { valid: false };
    if (parsed.exp < Math.floor(Date.now() / 1000)) return { valid: false };
    return { valid: true, username: parsed.sub };
  } catch {
    return { valid: false };
  }
}

export function requireSecPayAdmin(
  req: NextRequest
): { ok: true; username: string } | { ok: false; response: NextResponse } {
  if (!isAdminAuthConfigured()) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Admin auth env vars (SECPAY_ADMIN_USERNAME, SECPAY_ADMIN_PASSWORD, SECPAY_SESSION_SECRET) not configured." },
        { status: 503 }
      ),
    };
  }
  const cookieVal = req.cookies.get(SECPAY_SESSION_COOKIE)?.value;
  const check = verifyAdminSessionToken(cookieVal);
  if (!check.valid || !check.username) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Unauthorized. Admin sign-in required." }, { status: 401 }),
    };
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
