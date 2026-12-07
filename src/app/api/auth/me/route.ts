import { NextRequest, NextResponse } from "next/server";
import { isAdminAuthConfigured, requireSecPayAdmin } from "@/lib/secpay-auth";
import { getGatewayConfig, getMerchantBranding } from "@/lib/secpay-gateway";
import { isSupabaseAdminConfigured } from "@/lib/supabase-admin";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await requireSecPayAdmin(req);
  const gw = getGatewayConfig();
  const brand = getMerchantBranding();

  if (!auth.ok) {
    return NextResponse.json(
      {
        authenticated: false,
        authConfigured: isAdminAuthConfigured(),
        dbConfigured: isSupabaseAdminConfigured(),
      },
      { status: 200 }
    );
  }

  return NextResponse.json({
    authenticated: true,
    username: auth.username,
    authConfigured: true,
    dbConfigured: isSupabaseAdminConfigured(),
    gateway: {
      provider: gw.provider,
      currency: gw.currency,
      configured: gw.configured,
      webhookConfigured: gw.webhookConfigured,
      payeeName: gw.payeeName,
    },
    branding: {
      merchantName: brand.merchantName,
      invoicePrefix: brand.invoicePrefix,
    },
  });
}
