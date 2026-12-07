import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { requireSecPayAdmin } from "@/lib/secpay-auth";
import { getGatewayConfig, getMerchantBranding } from "@/lib/secpay-gateway";
import { getSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase-admin";
import { sendMerchantInvoiceEmail } from "@/lib/invoice-mailer";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = requireSecPayAdmin(req);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "Database not configured (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY)" }, { status: 503 });
  }

  const db = getSupabaseAdmin();
  const includeUnpaid = req.nextUrl.searchParams.get("includeUnpaid") === "1";

  let ordersQuery = db
    .from("secpay_orders")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(250);
  if (!includeUnpaid) {
    ordersQuery = ordersQuery.in("status", ["paid", "late_review", "refunded"]);
  }

  const [ordersRes, txRes, invRes, sigRes, auditRes] = await Promise.all([
    ordersQuery,
    db.from("secpay_transactions").select("*").order("created_at", { ascending: false }).limit(250),
    db.from("secpay_invoices").select("*").order("issued_at", { ascending: false }).limit(250),
    db.from("secpay_bank_signals").select("*").order("received_at", { ascending: false }).limit(150),
    db.from("secpay_audit_logs").select("*").order("created_at", { ascending: false }).limit(100),
  ]);

  const orders = ordersRes.data || [];
  const transactions = txRes.data || [];
  const invoices = invRes.data || [];
  const signals = sigRes.data || [];
  const auditLogs = auditRes.data || [];

  const totalRevenueMinor = transactions.reduce((s, t) => s + Number(t.amount_minor || 0), 0);

  // Daily revenue series (last 7 days)
  const dayMap = new Map<string, number>();
  for (let i = 6; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
    dayMap.set(d, 0);
  }
  for (const tx of transactions) {
    const day = String(tx.verified_at || tx.created_at || "").slice(0, 10);
    if (dayMap.has(day)) {
      dayMap.set(day, (dayMap.get(day) || 0) + Number(tx.amount_minor || 0));
    }
  }
  const dailyRevenue = Array.from(dayMap.entries()).map(([date, amountMinor]) => ({ date, amountMinor }));

  // Verification source breakdown
  const sourceCounts: Record<string, number> = { imap_poller: 0, webhook_hmac: 0, admin_manual: 0 };
  for (const tx of transactions) {
    const src = String(tx.verification_source || "admin_manual");
    sourceCounts[src] = (sourceCounts[src] || 0) + 1;
  }

  // Provider breakdown
  const providerCounts: Record<string, number> = {};
  for (const tx of transactions) {
    const prov = String(tx.provider || "generic");
    providerCounts[prov] = (providerCounts[prov] || 0) + 1;
  }

  const gw = getGatewayConfig();
  return NextResponse.json({
    ok: true,
    gateway: {
      provider: gw.provider,
      currency: gw.currency,
      configured: gw.configured,
      webhookConfigured: gw.webhookConfigured,
    },
    summary: {
      totalRevenueMinor,
      totalTransactions: transactions.length,
      pendingOrders: orders.filter((o) => o.status === "pending").length,
      lateReviewOrders: orders.filter((o) => o.status === "late_review").length,
      totalInvoices: invoices.length,
      totalSignals: signals.length,
    },
    analytics: {
      dailyRevenue,
      sourceCounts,
      providerCounts,
    },
    orders,
    transactions,
    invoices,
    signals,
    auditLogs,
  });
}

export async function POST(req: NextRequest) {
  const auth = requireSecPayAdmin(req);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "Database not configured" }, { status: 503 });
  }

  const db = getSupabaseAdmin();
  const brand = getMerchantBranding();
  const body = (await req.json().catch(() => ({}))) as {
    action?: "confirm" | "cancel" | "refund" | "delete_invoice";
    orderId?: string;
    invoiceId?: string;
    utr?: string;
  };

  const action = body.action;
  if (action === "delete_invoice") {
    const invoiceId = String(body.invoiceId || "").trim();
    if (!invoiceId) return NextResponse.json({ error: "invoiceId is required" }, { status: 400 });

    const { data: inv } = await db
      .from("secpay_invoices")
      .select("id, invoice_number, customer_ref")
      .eq("id", invoiceId)
      .maybeSingle();
    if (!inv) return NextResponse.json({ error: "Invoice not found" }, { status: 404 });

    const { error: delErr } = await db.from("secpay_invoices").delete().eq("id", invoiceId);
    if (delErr) return NextResponse.json({ error: delErr.message }, { status: 500 });

    await db.from("secpay_audit_logs").insert([
      {
        admin_user: auth.username,
        action: "invoice_deleted",
        target_id: invoiceId,
        details: { invoice_number: inv.invoice_number, customer_ref: inv.customer_ref },
      },
    ]);
    return NextResponse.json({ ok: true, deleted: invoiceId });
  }

  const orderId = String(body.orderId || "").trim();
  if (!orderId || !["confirm", "cancel", "refund"].includes(String(action))) {
    return NextResponse.json(
      { error: "Valid orderId and action (confirm|cancel|refund|delete_invoice) required" },
      { status: 400 }
    );
  }

  const { data: order } = await db.from("secpay_orders").select("*").eq("id", orderId).maybeSingle();
  if (!order) return NextResponse.json({ error: "Order not found" }, { status: 404 });

  if (action === "confirm") {
    const utr = String(body.utr || order.utr || order.customer_submitted_utr || "")
      .replace(/\s+/g, "")
      .trim()
      .toUpperCase();
    if (!/^[A-Z0-9]{10,32}$/.test(utr)) {
      return NextResponse.json(
        { error: "Valid alphanumeric UTR / Transaction ID (10-32 chars) is required to confirm." },
        { status: 400 }
      );
    }

    const rawHash = crypto.createHash("sha256").update(`admin:${auth.username}:${orderId}:${utr}`).digest("hex");
    const { data: rpcRes, error: rpcErr } = await db.rpc("confirm_secpay_payment", {
      p_order_id: order.id,
      p_amount_minor: order.expected_amount_minor,
      p_utr: utr,
      p_source: "admin_manual",
      p_raw_signal_hash: rawHash,
      p_invoice_prefix: brand.invoicePrefix,
    });

    const typedRes = rpcRes as {
      ok?: boolean;
      error?: string;
      invoice_number?: string;
      period_start?: string;
      period_end?: string;
    } | null;

    if (rpcErr || !typedRes?.ok) {
      return NextResponse.json(
        { error: rpcErr?.message || typedRes?.error || "Manual confirm failed" },
        { status: 409 }
      );
    }

    await db.from("secpay_audit_logs").insert([
      {
        admin_user: auth.username,
        action: "order_confirmed_manual",
        target_id: order.id,
        details: { order_ref: order.order_ref, utr, invoice_number: typedRes.invoice_number },
      },
    ]);

    if (order.customer_email && typedRes.invoice_number && typedRes.period_start && typedRes.period_end) {
      void sendMerchantInvoiceEmail({
        invoiceNumber: typedRes.invoice_number,
        customerRef: order.customer_ref,
        customerEmail: order.customer_email,
        planCode: order.plan_code,
        durationMonths: order.duration_months,
        amountMinor: order.expected_amount_minor,
        currency: order.currency,
        utr,
        periodStart: typedRes.period_start,
        periodEnd: typedRes.period_end,
      });
    }

    return NextResponse.json({ ok: true, result: typedRes });
  }

  const nextStatus = action === "cancel" ? "cancelled" : "refunded";
  await db
    .from("secpay_orders")
    .update({ status: nextStatus, updated_at: new Date().toISOString() })
    .eq("id", order.id);

  await db.from("secpay_audit_logs").insert([
    {
      admin_user: auth.username,
      action: `order_${nextStatus}`,
      target_id: order.id,
      details: { order_ref: order.order_ref },
    },
  ]);

  return NextResponse.json({ ok: true, status: nextStatus });
}
