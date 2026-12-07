import { NextRequest, NextResponse } from "next/server";
import { getGatewayConfig, getMerchantBranding, verifyWebhookHmac } from "@/lib/secpay-gateway";
import { getSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase-admin";
import { sendMerchantInvoiceEmail } from "@/lib/invoice-mailer";

export const dynamic = "force-dynamic";

const CLOCK_SKEW_MS = 60_000;

export async function POST(req: NextRequest) {
  const cfg = getGatewayConfig();
  if (!cfg.webhookConfigured) {
    return NextResponse.json({ error: "SECPAY_WEBHOOK_HMAC_SECRET is not configured" }, { status: 503 });
  }
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "Database not configured" }, { status: 503 });
  }

  const ts = String(req.headers.get("x-secpay-timestamp") || "").trim();
  const nonce = String(req.headers.get("x-secpay-nonce") || "").trim();
  const sig = String(req.headers.get("x-secpay-signature") || "").trim();

  const tsSec = Number(ts);
  if (!Number.isFinite(tsSec) || Math.abs(Date.now() - tsSec * 1000) > CLOCK_SKEW_MS) {
    return NextResponse.json({ error: "Expired or invalid timestamp" }, { status: 401 });
  }
  if (!nonce || nonce.length < 16 || nonce.length > 128) {
    return NextResponse.json({ error: "Invalid nonce" }, { status: 401 });
  }

  const rawBody = await req.text();
  if (rawBody.length > 16 * 1024) {
    return NextResponse.json({ error: "Payload too large" }, { status: 413 });
  }
  if (!verifyWebhookHmac(cfg.hmacSecret, ts, nonce, rawBody, sig)) {
    return NextResponse.json({ error: "Invalid HMAC signature" }, { status: 401 });
  }

  let payload: {
    amount_minor?: unknown;
    utr?: unknown;
    order_ref?: unknown;
    provider?: unknown;
    source?: unknown;
    raw_signal_hash?: unknown;
  } = {};
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const amountMinor = Number(payload.amount_minor);
  const utr = String(payload.utr || "")
    .replace(/\s+/g, "")
    .trim()
    .toUpperCase();
  const orderRef = payload.order_ref ? String(payload.order_ref).trim().toUpperCase() : null;
  const provider = String(payload.provider || cfg.provider || "generic").trim().toLowerCase();
  const source = payload.source === "webhook_hmac" || payload.source === "imap_poller" ? payload.source : "imap_poller";
  const rawSignalHash = String(payload.raw_signal_hash || "").trim() || "unknown";

  if (!Number.isInteger(amountMinor) || amountMinor <= 0 || !/^[A-Z0-9]{10,32}$/.test(utr)) {
    return NextResponse.json({ error: "Valid integer amount_minor and UTR required" }, { status: 400 });
  }

  const db = getSupabaseAdmin();

  // Replay protection
  const { data: existingNonce } = await db
    .from("secpay_bank_signals")
    .select("id")
    .eq("nonce", nonce)
    .maybeSingle();
  if (existingNonce) {
    return NextResponse.json({ error: "Replay nonce detected" }, { status: 409 });
  }

  // Global UTR uniqueness
  const { data: existingTx } = await db
    .from("secpay_transactions")
    .select("id")
    .eq("utr", utr)
    .maybeSingle();
  if (existingTx) {
    await db.from("secpay_bank_signals").insert([
      {
        nonce,
        source,
        provider,
        amount_minor: amountMinor,
        utr,
        raw_payload: payload,
        status: "duplicate_utr",
      },
    ]);
    return NextResponse.json({ ok: true, status: "duplicate_utr" });
  }

  // Match pending order (by order_ref first, then by exact amount_minor)
  let matchedOrder = null;
  if (orderRef) {
    const { data } = await db
      .from("secpay_orders")
      .select("*")
      .eq("order_ref", orderRef)
      .eq("status", "pending")
      .maybeSingle();
    matchedOrder = data;
  }

  if (!matchedOrder) {
    const { data: candidates } = await db
      .from("secpay_orders")
      .select("*")
      .eq("status", "pending")
      .eq("expected_amount_minor", amountMinor)
      .gt("expires_at", new Date().toISOString())
      .order("created_at", { ascending: false })
      .limit(2);

    if (candidates && candidates.length === 1) {
      matchedOrder = candidates[0];
    } else if (candidates && candidates.length > 1) {
      const utrMatch = candidates.find((c) => c.customer_submitted_utr === utr);
      matchedOrder = utrMatch || candidates[0];
    }
  }

  if (!matchedOrder) {
    await db.from("secpay_bank_signals").insert([
      {
        nonce,
        source,
        provider,
        amount_minor: amountMinor,
        utr,
        raw_payload: payload,
        status: "unmatched",
      },
    ]);
    return NextResponse.json({ ok: true, status: "unmatched" });
  }

  const brand = getMerchantBranding();
  const { data: rpcRes, error: rpcErr } = await db.rpc("confirm_secpay_payment", {
    p_order_id: matchedOrder.id,
    p_amount_minor: amountMinor,
    p_utr: utr,
    p_source: source,
    p_raw_signal_hash: rawSignalHash,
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
    const sigStatus = typedRes?.error === "order_expired_late_review" ? "late_review" : "rejected";
    await db.from("secpay_bank_signals").insert([
      {
        nonce,
        source,
        provider,
        amount_minor: amountMinor,
        utr,
        matched_order_id: matchedOrder.id,
        raw_payload: payload,
        status: sigStatus,
      },
    ]);
    return NextResponse.json({ ok: false, status: sigStatus, error: rpcErr?.message || typedRes?.error }, { status: 409 });
  }

  await db.from("secpay_bank_signals").insert([
    {
      nonce,
      source,
      provider,
      amount_minor: amountMinor,
      utr,
      matched_order_id: matchedOrder.id,
      raw_payload: payload,
      status: "matched",
    },
  ]);

  if (matchedOrder.customer_email && typedRes.invoice_number && typedRes.period_start && typedRes.period_end) {
    void sendMerchantInvoiceEmail({
      invoiceNumber: typedRes.invoice_number,
      customerRef: matchedOrder.customer_ref,
      customerEmail: matchedOrder.customer_email,
      planCode: matchedOrder.plan_code,
      durationMonths: matchedOrder.duration_months,
      amountMinor,
      currency: matchedOrder.currency,
      utr,
      periodStart: typedRes.period_start,
      periodEnd: typedRes.period_end,
    });
  }

  return NextResponse.json({ ok: true, status: "matched", invoice_number: typedRes.invoice_number });
}
