-- ==============================================================================
-- SecPay — Standalone Payment Gateway Database Schema
-- Made by SoTaNik_AI
--
-- Tables:
--   1. secpay_orders        : Checkout orders, QR URIs, provider & status
--   2. secpay_transactions  : Immutable verified transaction ledger
--   3. secpay_invoices      : Sequential invoice records (custom merchant brand)
--   4. secpay_bank_signals  : Signed webhook & IMAP signal audit log (replay-safe)
--   5. secpay_audit_logs    : Admin action audit trail
--   6. confirm_secpay_payment() : Atomic confirmation RPC with row-level locking
-- ==============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Payment Orders
CREATE TABLE IF NOT EXISTS public.secpay_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_ref TEXT NOT NULL UNIQUE,
  customer_ref TEXT NOT NULL,
  customer_email TEXT,
  plan_code TEXT NOT NULL,
  duration_months INTEGER NOT NULL DEFAULT 1 CHECK (duration_months > 0),
  provider TEXT NOT NULL DEFAULT 'generic',
  currency TEXT NOT NULL DEFAULT 'INR',
  base_amount_minor INTEGER NOT NULL CHECK (base_amount_minor > 0),
  discount_minor INTEGER NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  expected_amount_minor INTEGER NOT NULL CHECK (expected_amount_minor > 0),
  qr_uri TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'paid', 'expired', 'cancelled', 'late_review', 'refunded')),
  utr TEXT UNIQUE,
  customer_submitted_utr TEXT,
  idempotency_key TEXT UNIQUE,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  expires_at TIMESTAMPTZ NOT NULL,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_secpay_orders_customer_created
  ON public.secpay_orders (customer_ref, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_secpay_orders_status_expires
  ON public.secpay_orders (status, expires_at);

-- 2. Immutable Verified Transactions Ledger
CREATE TABLE IF NOT EXISTS public.secpay_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.secpay_orders(id) ON DELETE RESTRICT,
  customer_ref TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  provider TEXT NOT NULL DEFAULT 'generic',
  utr TEXT NOT NULL UNIQUE,
  verification_source TEXT NOT NULL
    CHECK (verification_source IN ('webhook_hmac', 'imap_poller', 'admin_manual')),
  raw_signal_hash TEXT NOT NULL,
  verified_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_secpay_tx_customer_created
  ON public.secpay_transactions (customer_ref, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_secpay_tx_verified_at
  ON public.secpay_transactions (verified_at DESC);

-- 3. Sequential Invoices
CREATE SEQUENCE IF NOT EXISTS public.secpay_invoice_seq START 100001;

CREATE TABLE IF NOT EXISTS public.secpay_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_number TEXT NOT NULL UNIQUE,
  order_id UUID NOT NULL UNIQUE REFERENCES public.secpay_orders(id) ON DELETE RESTRICT,
  transaction_id UUID NOT NULL UNIQUE REFERENCES public.secpay_transactions(id) ON DELETE RESTRICT,
  customer_ref TEXT NOT NULL,
  customer_email TEXT,
  plan_code TEXT NOT NULL,
  duration_months INTEGER NOT NULL DEFAULT 1,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  utr TEXT NOT NULL,
  period_start TIMESTAMPTZ NOT NULL,
  period_end TIMESTAMPTZ NOT NULL,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 4. Bank / Webhook Signal Audit Log (Nonce Replay Protection)
CREATE TABLE IF NOT EXISTS public.secpay_bank_signals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  nonce TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'generic',
  amount_minor INTEGER,
  utr TEXT,
  matched_order_id UUID REFERENCES public.secpay_orders(id) ON DELETE SET NULL,
  raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL
    CHECK (status IN ('matched', 'unmatched', 'duplicate_utr', 'late_review', 'rejected')),
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_secpay_signals_received
  ON public.secpay_bank_signals (received_at DESC);

-- 5. Admin Audit Logs
CREATE TABLE IF NOT EXISTS public.secpay_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user TEXT NOT NULL,
  action TEXT NOT NULL,
  target_id TEXT,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_secpay_audit_created
  ON public.secpay_audit_logs (created_at DESC);

-- 6. Strict Row Level Security (Service Role Only)
ALTER TABLE public.secpay_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.secpay_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.secpay_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.secpay_bank_signals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.secpay_audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS service_role_all_secpay_orders ON public.secpay_orders;
CREATE POLICY service_role_all_secpay_orders ON public.secpay_orders
  FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS service_role_all_secpay_tx ON public.secpay_transactions;
CREATE POLICY service_role_all_secpay_tx ON public.secpay_transactions
  FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS service_role_all_secpay_inv ON public.secpay_invoices;
CREATE POLICY service_role_all_secpay_inv ON public.secpay_invoices
  FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS service_role_all_secpay_signals ON public.secpay_bank_signals;
CREATE POLICY service_role_all_secpay_signals ON public.secpay_bank_signals
  FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS service_role_all_secpay_audit ON public.secpay_audit_logs;
CREATE POLICY service_role_all_secpay_audit ON public.secpay_audit_logs
  FOR ALL TO service_role USING (true) WITH CHECK (true);

-- 7. Atomic Payment Confirmation RPC
CREATE OR REPLACE FUNCTION public.confirm_secpay_payment(
  p_order_id UUID,
  p_amount_minor INTEGER,
  p_utr TEXT,
  p_source TEXT,
  p_raw_signal_hash TEXT,
  p_invoice_prefix TEXT DEFAULT 'INV'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.secpay_orders%ROWTYPE;
  v_period_start TIMESTAMPTZ;
  v_period_end TIMESTAMPTZ;
  v_tx_id UUID;
  v_inv_id UUID;
  v_inv_num TEXT;
  v_prefix TEXT;
BEGIN
  SELECT * INTO v_order
  FROM public.secpay_orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'order_not_found');
  END IF;

  IF v_order.status <> 'pending' AND NOT (p_source = 'admin_manual' AND v_order.status IN ('expired', 'late_review')) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_order_state', 'status', v_order.status);
  END IF;

  IF p_amount_minor <> v_order.expected_amount_minor THEN
    RETURN jsonb_build_object('ok', false, 'error', 'amount_mismatch');
  END IF;

  IF v_order.expires_at < now() AND p_source <> 'admin_manual' THEN
    UPDATE public.secpay_orders
    SET status = 'late_review', updated_at = now()
    WHERE id = v_order.id;
    RETURN jsonb_build_object('ok', false, 'error', 'order_expired_late_review');
  END IF;

  v_period_start := now();
  v_period_end := v_period_start + (v_order.duration_months || ' months')::INTERVAL;

  UPDATE public.secpay_orders
  SET status = 'paid',
      utr = p_utr,
      paid_at = now(),
      updated_at = now()
  WHERE id = v_order.id;

  INSERT INTO public.secpay_transactions (
    order_id, customer_ref, amount_minor, currency, provider, utr, verification_source, raw_signal_hash
  ) VALUES (
    v_order.id, v_order.customer_ref, p_amount_minor, v_order.currency, v_order.provider, p_utr, p_source, p_raw_signal_hash
  )
  RETURNING id INTO v_tx_id;

  v_prefix := COALESCE(NULLIF(upper(trim(p_invoice_prefix)), ''), 'INV');
  v_inv_num := v_prefix || '-' || to_char(now(), 'YYYYMM') || '-' || nextval('public.secpay_invoice_seq');

  INSERT INTO public.secpay_invoices (
    invoice_number, order_id, transaction_id, customer_ref, customer_email,
    plan_code, duration_months, amount_minor, currency, utr, period_start, period_end
  ) VALUES (
    v_inv_num, v_order.id, v_tx_id, v_order.customer_ref, v_order.customer_email,
    v_order.plan_code, v_order.duration_months, p_amount_minor, v_order.currency, p_utr, v_period_start, v_period_end
  )
  RETURNING id INTO v_inv_id;

  RETURN jsonb_build_object(
    'ok', true,
    'order_id', v_order.id,
    'transaction_id', v_tx_id,
    'invoice_id', v_inv_id,
    'invoice_number', v_inv_num,
    'period_start', v_period_start,
    'period_end', v_period_end
  );
END;
$$;

COMMIT;
