import { NextRequest, NextResponse } from "next/server";
import {
  attachSessionCookie,
  checkLoginRateLimit,
  createAdminSessionToken,
  getClientIp,
  isAdminAuthConfigured,
  verifyEnvAdminCredentials,
} from "@/lib/secpay-auth";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (!isAdminAuthConfigured()) {
    return NextResponse.json(
      {
        error:
          "SecPay admin credentials are not configured. Set SECPAY_ADMIN_USERNAME, SECPAY_ADMIN_PASSWORD, and SECPAY_SESSION_SECRET in .env.local.",
      },
      { status: 503 }
    );
  }

  const ip = getClientIp(req);
  if (!checkLoginRateLimit(ip)) {
    return NextResponse.json(
      { error: "Too many login attempts. Please wait 15 minutes." },
      { status: 429 }
    );
  }

  const body = (await req.json().catch(() => ({}))) as {
    username?: unknown;
    password?: unknown;
  };
  const username = String(body.username || "").trim();
  const password = String(body.password || "");

  if (!username || !password) {
    return NextResponse.json({ error: "Username and password are required." }, { status: 400 });
  }

  if (!verifyEnvAdminCredentials(username, password)) {
    return NextResponse.json({ error: "Invalid credentials." }, { status: 401 });
  }

  const token = createAdminSessionToken(username);
  const res = NextResponse.json({ ok: true, username });
  attachSessionCookie(res, token);
  return res;
}
