import crypto from "node:crypto";

export type SecPayProvider =
  | "generic"
  | "fampay"
  | "gpay"
  | "phonepe"
  | "paytm"
  | "hdfc"
  | "icici"
  | "sbi"
  | "axis"
  | "custom";

export interface SecPayPlan {
  code: string;
  label: string;
  monthlyMinor: number;
}

export const DEFAULT_PLANS: Record<string, SecPayPlan> = {
  starter: { code: "starter", label: "Starter", monthlyMinor: 49900 },
  pro: { code: "pro", label: "Pro", monthlyMinor: 149900 },
  enterprise: { code: "enterprise", label: "Enterprise", monthlyMinor: 299900 },
};

export const DURATION_DISCOUNT_BPS: Record<number, number> = {
  1: 0,
  3: 500,
  6: 1000,
  12: 1500,
};

export function getGatewayConfig() {
  const provider = ((process.env.SECPAY_PROVIDER || "generic").trim().toLowerCase() ||
    "generic") as SecPayProvider;
  const upiId = (process.env.SECPAY_UPI_ID || "").trim();
  const payeeName = (process.env.SECPAY_PAYEE_NAME || "Merchant").trim();
  const currency = (process.env.SECPAY_CURRENCY || "INR").trim().toUpperCase();
  const orderPrefix = (process.env.SECPAY_ORDER_PREFIX || "SP").trim().toUpperCase().replace(/[^A-Z0-9]/g, "") || "SP";
  const ttlMinutes = Math.max(5, Math.min(120, Number(process.env.SECPAY_ORDER_TTL_MINUTES || 15) || 15));
  const hmacSecret = (process.env.SECPAY_WEBHOOK_HMAC_SECRET || "").trim();
  const customQrTemplate = (process.env.SECPAY_CUSTOM_QR_TEMPLATE || "").trim();

  return {
    provider,
    upiId,
    payeeName,
    currency,
    orderPrefix,
    ttlMinutes,
    hmacSecret,
    customQrTemplate,
    configured: Boolean(upiId && !upiId.includes("your-merchant-vpa")),
    webhookConfigured: Boolean(hmacSecret && !hmacSecret.includes("replace-with")),
  };
}

export function getMerchantBranding() {
  return {
    merchantName: (process.env.SECPAY_MERCHANT_NAME || "Merchant").trim(),
    merchantSubtitle: (process.env.SECPAY_MERCHANT_SUBTITLE || "Payment Receipt & Billing").trim(),
    merchantLogoUrl: (process.env.SECPAY_MERCHANT_LOGO_URL || "").trim(),
    supportEmail: (process.env.SECPAY_SUPPORT_EMAIL || "").trim(),
    invoicePrefix: (process.env.SECPAY_INVOICE_PREFIX || "INV").trim().toUpperCase().replace(/[^A-Z0-9]/g, "") || "INV",
  };
}

export function computeOrderPricing(params: {
  planCode: string;
  durationMonths: number;
  customAmountMinor?: number;
  saltMinor?: number;
}) {
  const months = [1, 3, 6, 12].includes(params.durationMonths) ? params.durationMonths : 1;
  const plan = DEFAULT_PLANS[params.planCode.toLowerCase()];
  const baseMinor =
    params.customAmountMinor && params.customAmountMinor > 0
      ? Math.round(params.customAmountMinor)
      : (plan?.monthlyMinor ?? 49900) * months;
  const discountBps = plan && !params.customAmountMinor ? DURATION_DISCOUNT_BPS[months] ?? 0 : 0;
  const discountMinor = Math.floor((baseMinor * discountBps) / 10_000);
  const saltMinor = Math.max(0, Math.min(99, Math.floor(params.saltMinor ?? 0)));
  const expectedMinor = Math.max(100, baseMinor - discountMinor + saltMinor);
  return { baseMinor, discountMinor, saltMinor, expectedMinor, months };
}

export function buildCrossPlatformQrUri(params: {
  provider: SecPayProvider;
  upiId: string;
  payeeName: string;
  expectedMinor: number;
  currency: string;
  orderRef: string;
  planCode: string;
  months: number;
  customTemplate?: string;
}): string {
  const amountMajor = (params.expectedMinor / 100).toFixed(2);
  const note = `${params.orderRef} ${params.planCode.toUpperCase()} ${params.months}M`;

  if (params.provider === "custom" && params.customTemplate) {
    return params.customTemplate
      .replace(/\{upi_id\}/g, encodeURIComponent(params.upiId))
      .replace(/\{payee_name\}/g, encodeURIComponent(params.payeeName))
      .replace(/\{amount\}/g, encodeURIComponent(amountMajor))
      .replace(/\{currency\}/g, encodeURIComponent(params.currency))
      .replace(/\{order_ref\}/g, encodeURIComponent(params.orderRef))
      .replace(/\{note\}/g, encodeURIComponent(note));
  }

  const qs = new URLSearchParams({
    pa: params.upiId,
    pn: params.payeeName,
    am: amountMajor,
    cu: params.currency,
    tn: note,
    tr: params.orderRef,
  });

  switch (params.provider) {
    case "gpay":
      return `tez://upi/pay?${qs.toString()}`;
    case "phonepe":
      return `phonepe://pay?${qs.toString()}`;
    case "paytm":
      return `paytmmp://pay?${qs.toString()}`;
    default:
      // Standard NPCI UPI deep-link works across FamPay, GPay, PhonePe, Paytm, BHIM, HDFC, ICICI, SBI, Axis
      return `upi://pay?${qs.toString()}`;
  }
}

export function formatMinorCurrency(minor: number, currency = "INR"): string {
  const major = (minor / 100).toFixed(2);
  return currency.toUpperCase() === "INR" ? `₹${major}` : `${currency.toUpperCase()} ${major}`;
}

export function verifyWebhookHmac(
  secret: string,
  timestamp: string,
  nonce: string,
  rawBody: string,
  providedSigHex: string
): boolean {
  if (!secret || !timestamp || !nonce || !providedSigHex) return false;
  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${nonce}.${rawBody}`, "utf8")
    .digest("hex");
  const bufA = Buffer.from(expected, "utf8");
  const bufB = Buffer.from(providedSigHex.trim().toLowerCase(), "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}
