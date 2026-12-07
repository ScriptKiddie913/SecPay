import { NextRequest, NextResponse } from "next/server";
import { requireSecPayAdmin } from "@/lib/secpay-auth";
import { buildMerchantInvoiceHtml } from "@/lib/invoice-mailer";
import { getSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase-admin";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireSecPayAdmin(req);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "Database not configured" }, { status: 503 });
  }

  const { id } = await context.params;
  const db = getSupabaseAdmin();
  const { data: inv } = await db
    .from("secpay_invoices")
    .select("*")
    .eq("id", id)
    .maybeSingle();

  if (!inv) {
    return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
  }

  const html = buildMerchantInvoiceHtml({
    invoiceNumber: inv.invoice_number,
    customerRef: inv.customer_ref,
    customerEmail: inv.customer_email,
    planCode: inv.plan_code,
    durationMonths: inv.duration_months,
    amountMinor: inv.amount_minor,
    currency: inv.currency,
    utr: inv.utr,
    periodStart: inv.period_start,
    periodEnd: inv.period_end,
    issuedAt: inv.issued_at,
  });

  return new NextResponse(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
