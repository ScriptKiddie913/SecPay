import { NextRequest, NextResponse } from "next/server";
import { requireSecPayAdmin, verifySameOrigin } from "@/lib/secpay-auth";
import { getSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase-admin";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const originCheck = verifySameOrigin(req);
  if (!originCheck.ok) return originCheck.response;

  const auth = await requireSecPayAdmin(req);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "Database not configured" }, { status: 503 });
  }

  const body = (await req.json().catch(() => ({}))) as {
    orderId?: unknown;
    utr?: unknown;
  };
  const orderId = String(body.orderId || "").trim();
  const utr = String(body.utr || "")
    .replace(/\s+/g, "")
    .trim()
    .toUpperCase();

  if (!orderId || !/^[A-Z0-9]{10,32}$/.test(utr)) {
    return NextResponse.json({ error: "Valid orderId and alphanumeric UTR (10-32 chars) required." }, { status: 400 });
  }

  const db = getSupabaseAdmin();
  const { error } = await db
    .from("secpay_orders")
    .update({ customer_submitted_utr: utr, updated_at: new Date().toISOString() })
    .eq("id", orderId);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true, orderId, customer_submitted_utr: utr });
}
