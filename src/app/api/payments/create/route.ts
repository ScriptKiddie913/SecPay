import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import QRCode from "qrcode";
import { requireSecPayAdmin, verifySameOrigin } from "@/lib/secpay-auth";
import {
  buildCrossPlatformQrUri,
  computeOrderPricing,
  getGatewayConfig,
  SecPayProvider,
} from "@/lib/secpay-gateway";
import { getSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase-admin";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const originCheck = verifySameOrigin(req);
  if (!originCheck.ok) return originCheck.response;

  const auth = await requireSecPayAdmin(req);
  if (!auth.ok) return auth.response;

  const cfg = getGatewayConfig();
  if (!cfg.configured) {
    return NextResponse.json(
      { error: "SECPAY_UPI_ID is not configured. Set your merchant VPA in .env.local." },
      { status: 503 }
    );
  }
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "Database not configured" }, { status: 503 });
  }

  const body = (await req.json().catch(() => ({}))) as {
    customerRef?: unknown;
    customerEmail?: unknown;
    planCode?: unknown;
    durationMonths?: unknown;
    customAmountMajor?: unknown;
    provider?: unknown;
    idempotencyKey?: unknown;
  };

  const customerRef = String(body.customerRef || "").trim().slice(0, 80);
  if (!customerRef) {
    return NextResponse.json({ error: "customerRef is required" }, { status: 400 });
  }
  const customerEmail = body.customerEmail ? String(body.customerEmail).trim().slice(0, 120) : null;
  const planCode = String(body.planCode || "pro").trim().toLowerCase().slice(0, 40) || "pro";
  const durationMonths = Number(body.durationMonths || 1);
  const customMinor =
    body.customAmountMajor && Number(body.customAmountMajor) > 0
      ? Math.round(Number(body.customAmountMajor) * 100)
      : undefined;
  const provider = (
    body.provider ? String(body.provider).trim().toLowerCase() : cfg.provider
  ) as SecPayProvider;

  const db = getSupabaseAdmin();

  const idempotencyKey =
    typeof body.idempotencyKey === "string" && body.idempotencyKey.trim().length >= 8
      ? `${customerRef}:${body.idempotencyKey.trim().slice(0, 80)}`
      : null;

  if (idempotencyKey) {
    const { data: existing } = await db
      .from("secpay_orders")
      .select("*")
      .eq("idempotency_key", idempotencyKey)
      .maybeSingle();

    if (existing && existing.status === "pending" && new Date(existing.expires_at).getTime() > Date.now()) {
      const qrDataUrl = await QRCode.toDataURL(existing.qr_uri, { width: 260, margin: 2 });
      return NextResponse.json({ ok: true, order: existing, qrDataUrl });
    }
  }

  // Expire stale pending orders first to free up paise offsets
  await db
    .from("secpay_orders")
    .update({ status: "expired", updated_at: new Date().toISOString() })
    .eq("status", "pending")
    .lt("expires_at", new Date().toISOString());

  // Query active pending amounts so we pick an unused unique paise offset (1..99)
  const { data: activePending } = await db
    .from("secpay_orders")
    .select("expected_amount_minor")
    .eq("status", "pending");
  const usedAmounts = new Set((activePending || []).map((r) => Number(r.expected_amount_minor)));

  const baseCheck = computeOrderPricing({
    planCode,
    durationMonths,
    customAmountMinor: customMinor,
    saltMinor: 0,
  });

  const candidateSalts: number[] = [];
  for (let s = 1; s <= 99; s++) {
    if (!usedAmounts.has(baseCheck.expectedMinor + s)) {
      candidateSalts.push(s);
    }
  }
  if (candidateSalts.length === 0) {
    return NextResponse.json(
      { error: "All 99 unique amount slots for this price tier are currently occupied by active pending orders. Retry shortly." },
      { status: 409 }
    );
  }

  const expiresAt = new Date(Date.now() + cfg.ttlMinutes * 60_000).toISOString();
  let inserted = null;
  let lastErrorMsg = "Failed to create order";

  // Retry up to 8 times in case of concurrent unique constraint (23505) collision
  for (let attempt = 0; attempt < Math.min(8, candidateSalts.length); attempt++) {
    const pickIdx = crypto.randomInt(0, candidateSalts.length);
    const saltMinor = candidateSalts.splice(pickIdx, 1)[0];

    const pricing = computeOrderPricing({
      planCode,
      durationMonths,
      customAmountMinor: customMinor,
      saltMinor,
    });

    const orderRef = `${cfg.orderPrefix}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    const qrUri = buildCrossPlatformQrUri({
      provider,
      upiId: cfg.upiId,
      payeeName: cfg.payeeName,
      expectedMinor: pricing.expectedMinor,
      currency: cfg.currency,
      orderRef,
      planCode,
      months: pricing.months,
      customTemplate: cfg.customQrTemplate,
    });

    const { data, error: insErr } = await db
      .from("secpay_orders")
      .insert([
        {
          order_ref: orderRef,
          customer_ref: customerRef,
          customer_email: customerEmail,
          plan_code: planCode,
          duration_months: pricing.months,
          provider,
          currency: cfg.currency,
          base_amount_minor: pricing.baseMinor,
          discount_minor: pricing.discountMinor,
          salt_minor: pricing.saltMinor,
          expected_amount_minor: pricing.expectedMinor,
          qr_uri: qrUri,
          status: "pending",
          idempotency_key: idempotencyKey,
          expires_at: expiresAt,
        },
      ])
      .select("*")
      .single();

    if (!insErr && data) {
      inserted = data;
      break;
    }
    lastErrorMsg = insErr?.message || lastErrorMsg;
    if (insErr?.code !== "23505") break;
  }

  if (!inserted) {
    return NextResponse.json({ error: lastErrorMsg }, { status: 409 });
  }

  const qrDataUrl = await QRCode.toDataURL(inserted.qr_uri, { width: 260, margin: 2 });
  return NextResponse.json({ ok: true, order: inserted, qrDataUrl });
}
