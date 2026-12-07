import { formatMinorCurrency, getMerchantBranding } from "./secpay-gateway";

export interface InvoiceHtmlParams {
  invoiceNumber: string;
  customerRef: string;
  customerEmail?: string | null;
  planCode: string;
  durationMonths: number;
  amountMinor: number;
  currency: string;
  utr: string;
  periodStart: string;
  periodEnd: string;
  issuedAt?: string;
}

function escapeHtml(val: string): string {
  return val
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Renders a neutral, merchant-configurable invoice HTML document.
 * Does NOT include SoTaNik_AI name or logo — uses SECPAY_MERCHANT_* env configuration.
 */
export function buildMerchantInvoiceHtml(params: InvoiceHtmlParams): string {
  const brand = getMerchantBranding();
  const merchantName = escapeHtml(brand.merchantName);
  const merchantSubtitle = escapeHtml(brand.merchantSubtitle);
  const logoHtml = brand.merchantLogoUrl
    ? `<td style="padding-right:12px;vertical-align:middle;"><img src="${escapeHtml(brand.merchantLogoUrl)}" alt="${merchantName}" width="36" height="36" style="display:block;border:1px solid #CBD5E1;object-fit:contain;" /></td>`
    : "";
  const supportHtml = brand.supportEmail
    ? ` | Support: <a href="mailto:${escapeHtml(brand.supportEmail)}" style="color:#1D4ED8;text-decoration:none;">${escapeHtml(brand.supportEmail)}</a>`
    : "";

  const amountStr = formatMinorCurrency(params.amountMinor, params.currency);
  const issuedDate = params.issuedAt ? new Date(params.issuedAt).toUTCString() : new Date().toUTCString();
  const recipient = escapeHtml(params.customerEmail || params.customerRef);

  return `<!doctype html>
<html>
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1.0" /></head>
<body style="margin:0;padding:24px 12px;background-color:#F1F5F9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0F172A;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:620px;margin:0 auto;background-color:#FFFFFF;border:1px solid #CBD5E1;">
    <tr>
      <td style="padding:20px 24px;border-bottom:2px solid #1D4ED8;background-color:#F8FAFC;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
          <tr>
            <td style="vertical-align:middle;">
              <table role="presentation" cellspacing="0" cellpadding="0">
                <tr>
                  ${logoHtml}
                  <td style="vertical-align:middle;">
                    <div style="font-size:16px;font-weight:700;letter-spacing:0.03em;color:#0F172A;">${merchantName}</div>
                    <div style="font-size:11px;font-family:'Courier New',monospace;letter-spacing:0.08em;text-transform:uppercase;color:#475569;">${merchantSubtitle}</div>
                  </td>
                </tr>
              </table>
            </td>
            <td style="text-align:right;vertical-align:middle;">
              <span style="display:inline-block;padding:4px 10px;background-color:#DBEAFE;border:1px solid #93C5FD;color:#1E40AF;font-size:11px;font-weight:700;letter-spacing:0.08em;">PAID</span>
              <div style="margin-top:6px;font-family:'Courier New',monospace;font-size:12px;font-weight:700;color:#0F172A;">${escapeHtml(params.invoiceNumber)}</div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
    <tr>
      <td style="padding:22px 24px;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-bottom:18px;font-size:13px;">
          <tr>
            <td style="color:#475569;padding-bottom:6px;">Billed To</td>
            <td style="text-align:right;font-family:'Courier New',monospace;font-weight:600;color:#0F172A;padding-bottom:6px;">${recipient}</td>
          </tr>
          <tr>
            <td style="color:#475569;padding-bottom:6px;">Issued On</td>
            <td style="text-align:right;color:#0F172A;padding-bottom:6px;">${escapeHtml(issuedDate)}</td>
          </tr>
          <tr>
            <td style="color:#475569;">Transaction Ref / UTR</td>
            <td style="text-align:right;font-family:'Courier New',monospace;color:#0F172A;">${escapeHtml(params.utr)}</td>
          </tr>
        </table>

        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #CBD5E1;background-color:#FFFFFF;">
          <tr style="background-color:#F1F5F9;">
            <th align="left" style="padding:10px 14px;font-size:11px;font-family:'Courier New',monospace;text-transform:uppercase;letter-spacing:0.08em;color:#475569;border-bottom:1px solid #CBD5E1;">Item &amp; Period</th>
            <th align="right" style="padding:10px 14px;font-size:11px;font-family:'Courier New',monospace;text-transform:uppercase;letter-spacing:0.08em;color:#475569;border-bottom:1px solid #CBD5E1;">Amount</th>
          </tr>
          <tr>
            <td style="padding:14px;">
              <div style="font-size:14px;font-weight:700;text-transform:uppercase;color:#0F172A;">${escapeHtml(params.planCode)} — ${params.durationMonths} Month(s)</div>
              <div style="font-size:11px;font-family:'Courier New',monospace;color:#475569;margin-top:6px;">Coverage: ${escapeHtml(params.periodStart.slice(0, 10))} to ${escapeHtml(params.periodEnd.slice(0, 10))}</div>
            </td>
            <td align="right" valign="top" style="padding:14px;font-family:'Courier New',monospace;font-size:14px;font-weight:700;color:#1D4ED8;white-space:nowrap;">${escapeHtml(amountStr)}</td>
          </tr>
        </table>
      </td>
    </tr>
    <tr>
      <td style="padding:14px 24px;border-top:1px solid #E2E8F0;background-color:#F8FAFC;font-size:11px;color:#475569;">
        ${merchantName}${supportHtml}
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export async function sendMerchantInvoiceEmail(params: InvoiceHtmlParams): Promise<{ ok: boolean; error?: string }> {
  const apiKey = (process.env.RESEND_API_KEY || "").trim();
  const brand = getMerchantBranding();
  const fromEmail = (process.env.RESEND_FROM_EMAIL || `${brand.merchantName} <${brand.supportEmail || "billing@localhost"}>`).trim();
  const to = String(params.customerEmail || "").trim();

  if (!apiKey || !to || !to.includes("@")) {
    return { ok: false, error: "RESEND_API_KEY missing or recipient email not provided" };
  }

  const html = buildMerchantInvoiceHtml(params);
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [to],
        subject: `${brand.merchantName} Invoice ${params.invoiceNumber}`,
        html,
      }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      return { ok: false, error: err?.message || `HTTP ${res.status}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Email dispatch failed" };
  }
}
