import { NextRequest, NextResponse } from "next/server";
import { requireSecPayAdmin } from "@/lib/secpay-auth";
import { getSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase-admin";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await requireSecPayAdmin(req);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "Database not configured" }, { status: 503 });
  }

  const orderId = String(req.nextUrl.searchParams.get("orderId") || "").trim();
  const orderRef = String(req.nextUrl.searchParams.get("orderRef") || "").trim().toUpperCase();
  if (!orderId && !orderRef) {
    return NextResponse.json({ error: "orderId or orderRef is required" }, { status: 400 });
  }

  const db = getSupabaseAdmin();
  let query = db.from("secpay_orders").select("*");
  query = orderId ? query.eq("id", orderId) : query.eq("order_ref", orderRef);
  const { data: order } = await query.maybeSingle();

  if (!order) return NextResponse.json({ error: "Order not found" }, { status: 404 });

  const { data: invoice } = await db
    .from("secpay_invoices")
    .select("id, invoice_number, issued_at")
    .eq("order_id", order.id)
    .maybeSingle();

  return NextResponse.json({ ok: true, order, invoice: invoice || null });
}
