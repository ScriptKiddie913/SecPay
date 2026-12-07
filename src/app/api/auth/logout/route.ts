import { NextRequest, NextResponse } from "next/server";
import {
  clearSessionCookie,
  revokeSessionToken,
  SECPAY_SESSION_COOKIE,
  verifySameOrigin,
} from "@/lib/secpay-auth";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const originCheck = verifySameOrigin(req);
  if (!originCheck.ok) return originCheck.response;

  const token = req.cookies.get(SECPAY_SESSION_COOKIE)?.value;
  await revokeSessionToken(token);

  const res = NextResponse.json({ ok: true });
  clearSessionCookie(res);
  return res;
}
