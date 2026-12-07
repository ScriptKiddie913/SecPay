"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  Copy,
  Download,
  FileText,
  Lock,
  LogOut,
  Moon,
  QrCode,
  Radio,
  RefreshCw,
  Search,
  ShieldCheck,
  Sun,
  Trash2,
  XCircle,
} from "lucide-react";

type TabId = "orders" | "transactions" | "invoices" | "signals" | "sandbox";

interface AuthState {
  loading: boolean;
  authenticated: boolean;
  username?: string;
  authConfigured: boolean;
  dbConfigured: boolean;
  gateway?: {
    provider: string;
    currency: string;
    configured: boolean;
    webhookConfigured: boolean;
    payeeName: string;
  };
  branding?: {
    merchantName: string;
    invoicePrefix: string;
  };
}

interface OrderRow {
  id: string;
  order_ref: string;
  customer_ref: string;
  customer_email: string | null;
  plan_code: string;
  duration_months: number;
  provider: string;
  currency: string;
  expected_amount_minor: number;
  qr_uri: string;
  status: string;
  utr: string | null;
  customer_submitted_utr: string | null;
  expires_at: string;
  paid_at: string | null;
  created_at: string;
}

interface TxRow {
  id: string;
  order_id: string;
  customer_ref: string;
  amount_minor: number;
  currency: string;
  provider: string;
  utr: string;
  verification_source: string;
  verified_at: string;
}

interface InvoiceRow {
  id: string;
  invoice_number: string;
  order_id: string;
  customer_ref: string;
  customer_email: string | null;
  plan_code: string;
  duration_months: number;
  amount_minor: number;
  currency: string;
  utr: string;
  status: string;
  issued_at: string;
}

interface SignalRow {
  id: string;
  nonce: string;
  source: string;
  provider: string;
  amount_minor: number | null;
  utr: string | null;
  status: string;
  received_at: string;
}

interface DashboardData {
  gateway: {
    provider: string;
    currency: string;
    configured: boolean;
    webhookConfigured: boolean;
  };
  summary: {
    totalRevenueMinor: number;
    totalTransactions: number;
    pendingOrders: number;
    lateReviewOrders: number;
    totalInvoices: number;
    totalSignals: number;
  };
  analytics: {
    dailyRevenue: Array<{ date: string; amountMinor: number }>;
    sourceCounts: Record<string, number>;
    providerCounts: Record<string, number>;
  };
  orders: OrderRow[];
  transactions: TxRow[];
  invoices: InvoiceRow[];
  signals: SignalRow[];
}

function fmtMoney(minor: number, currency = "INR"): string {
  const major = (minor / 100).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return currency.toUpperCase() === "INR" ? `₹${major}` : `${currency.toUpperCase()} ${major}`;
}

function fmtTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toISOString().replace("T", " ").slice(0, 19);
}

const STATUS_CLASS: Record<string, string> = {
  paid: "border-emerald-600/40 bg-emerald-600/10 text-emerald-700 dark:text-emerald-300",
  matched: "border-emerald-600/40 bg-emerald-600/10 text-emerald-700 dark:text-emerald-300",
  pending: "border-blue-600/40 bg-blue-600/10 text-blue-700 dark:text-blue-300",
  late_review: "border-amber-600/40 bg-amber-600/10 text-amber-700 dark:text-amber-300",
  unmatched: "border-amber-600/40 bg-amber-600/10 text-amber-700 dark:text-amber-300",
  duplicate_utr: "border-slate-500/40 bg-slate-500/10 text-slate-600 dark:text-slate-300",
  expired: "border-slate-500/40 bg-slate-500/10 text-slate-600 dark:text-slate-400",
  cancelled: "border-rose-600/40 bg-rose-600/10 text-rose-700 dark:text-rose-300",
  refunded: "border-rose-600/40 bg-rose-600/10 text-rose-700 dark:text-rose-300",
  rejected: "border-rose-600/40 bg-rose-600/10 text-rose-700 dark:text-rose-300",
};

export function SecPayDashboard() {
  const [darkMode, setDarkMode] = useState(true);
  const [auth, setAuth] = useState<AuthState>({
    loading: true,
    authenticated: false,
    authConfigured: true,
    dbConfigured: true,
  });

  // Login form state
  const [loginUser, setLoginUser] = useState("");
  const [loginPass, setLoginPass] = useState("");
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginErr, setLoginErr] = useState<string | null>(null);

  // Dashboard data state
  const [data, setData] = useState<DashboardData | null>(null);
  const [dataLoading, setDataLoading] = useState(false);
  const [includeUnpaid, setIncludeUnpaid] = useState(true);
  const [activeTab, setActiveTab] = useState<TabId>("orders");
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [utrInputs, setUtrInputs] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  // Sandbox QR Checkout state
  const [sbCustomer, setSbCustomer] = useState("customer_001");
  const [sbEmail, setSbEmail] = useState("");
  const [sbPlan, setSbPlan] = useState("pro");
  const [sbMonths, setSbMonths] = useState(1);
  const [sbCustomAmount, setSbCustomAmount] = useState("");
  const [sbProvider, setSbProvider] = useState("generic");
  const [sbBusy, setSbBusy] = useState(false);
  const [sbResult, setSbResult] = useState<{ order: OrderRow; qrDataUrl: string } | null>(null);
  const [sbUtr, setSbUtr] = useState("");
  const [sbStatusBusy, setSbStatusBusy] = useState(false);

  // Theme initialization
  useEffect(() => {
    const saved = typeof window !== "undefined" ? localStorage.getItem("secpay-theme") : null;
    const isDark = saved ? saved === "dark" : true;
    setDarkMode(isDark);
    document.documentElement.classList.toggle("dark", isDark);
  }, []);

  const toggleTheme = () => {
    const next = !darkMode;
    setDarkMode(next);
    document.documentElement.classList.toggle("dark", next);
    localStorage.setItem("secpay-theme", next ? "dark" : "light");
  };

  const showNotice = useCallback((type: "ok" | "err", text: string) => {
    setNotice({ type, text });
    setTimeout(() => setNotice(null), 5000);
  }, []);

  const checkSession = useCallback(async () => {
    try {
      const res = await fetch("/api/auth/me", { cache: "no-store" });
      const json = await res.json();
      setAuth({
        loading: false,
        authenticated: Boolean(json.authenticated),
        username: json.username,
        authConfigured: Boolean(json.authConfigured),
        dbConfigured: Boolean(json.dbConfigured),
        gateway: json.gateway,
        branding: json.branding,
      });
    } catch {
      setAuth((prev) => ({ ...prev, loading: false, authenticated: false }));
    }
  }, []);

  const loadPayments = useCallback(async () => {
    setDataLoading(true);
    try {
      const res = await fetch(`/api/admin/payments?includeUnpaid=${includeUnpaid ? "1" : "0"}`, {
        cache: "no-store",
      });
      if (res.status === 401) {
        setAuth((prev) => ({ ...prev, authenticated: false }));
        return;
      }
      const json = await res.json();
      if (!res.ok) {
        showNotice("err", json.error || "Failed to load SecPay analytics");
        return;
      }
      setData(json as DashboardData);
    } catch {
      showNotice("err", "Network error loading SecPay data");
    } finally {
      setDataLoading(false);
    }
  }, [includeUnpaid, showNotice]);

  useEffect(() => {
    void checkSession();
  }, [checkSession]);

  useEffect(() => {
    if (auth.authenticated && auth.dbConfigured) {
      void loadPayments();
    }
  }, [auth.authenticated, auth.dbConfigured, loadPayments]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginBusy(true);
    setLoginErr(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: loginUser, password: loginPass }),
      });
      const json = await res.json();
      if (!res.ok) {
        setLoginErr(json.error || "Sign-in failed");
        return;
      }
      setLoginPass("");
      await checkSession();
    } catch {
      setLoginErr("Network error during sign-in");
    } finally {
      setLoginBusy(false);
    }
  };

  const handleLogout = async () => {
    setBusyKey("logout");
    try {
      await fetch("/api/auth/logout", { method: "POST" });
      setData(null);
      await checkSession();
    } finally {
      setBusyKey(null);
    }
  };

  const handleOrderAction = async (
    orderId: string,
    action: "confirm" | "cancel" | "refund",
    fallbackUtr?: string
  ) => {
    const key = `${action}:${orderId}`;
    setBusyKey(key);
    try {
      const utrVal = (utrInputs[orderId] || fallbackUtr || "").trim();
      const res = await fetch("/api/admin/payments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId, action, utr: utrVal }),
      });
      const json = await res.json();
      if (!res.ok) {
        showNotice("err", json.error || `Failed to ${action} order`);
        return;
      }
      showNotice("ok", `Order ${action} completed.`);
      await loadPayments();
    } finally {
      setBusyKey(null);
    }
  };

  const handleVoidInvoice = async (invoiceId: string, invoiceNum: string) => {
    if (!window.confirm(`Void invoice ${invoiceNum}? Sequential numbering is preserved and the action is logged.`)) return;
    const key = `void:${invoiceId}`;
    setBusyKey(key);
    try {
      const res = await fetch("/api/admin/payments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "void_invoice", invoiceId }),
      });
      const json = await res.json();
      if (!res.ok) {
        showNotice("err", json.error || "Void failed");
        return;
      }
      showNotice("ok", `Voided invoice ${invoiceNum}`);
      await loadPayments();
    } finally {
      setBusyKey(null);
    }
  };

  const handleExportCsv = () => {
    if (!data?.orders?.length) return;
    const headers = [
      "order_ref",
      "customer_ref",
      "customer_email",
      "plan_code",
      "duration_months",
      "provider",
      "currency",
      "amount",
      "status",
      "utr",
      "created_at",
    ];
    const rows = data.orders.map((o) =>
      [
        o.order_ref,
        o.customer_ref,
        o.customer_email || "",
        o.plan_code,
        o.duration_months,
        o.provider,
        o.currency,
        (o.expected_amount_minor / 100).toFixed(2),
        o.status,
        o.utr || o.customer_submitted_utr || "",
        o.created_at,
      ]
        .map((v) => `"${String(v).replace(/"/g, '""')}"`)
        .join(",")
    );
    const csv = [headers.join(","), ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `secpay-orders-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showNotice("ok", `Exported ${data.orders.length} order(s) to CSV.`);
  };

  const handleSandboxCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSbBusy(true);
    try {
      const res = await fetch("/api/payments/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          customerRef: sbCustomer,
          customerEmail: sbEmail || undefined,
          planCode: sbPlan,
          durationMonths: sbMonths,
          customAmountMajor: sbCustomAmount ? Number(sbCustomAmount) : undefined,
          provider: sbProvider,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        showNotice("err", json.error || "Failed to create QR order");
        return;
      }
      setSbResult({ order: json.order, qrDataUrl: json.qrDataUrl });
      showNotice("ok", `Created QR order ${json.order.order_ref}`);
      await loadPayments();
    } finally {
      setSbBusy(false);
    }
  };

  const handleSandboxPoll = async () => {
    if (!sbResult?.order?.id) return;
    setSbStatusBusy(true);
    try {
      const res = await fetch(`/api/payments/status?orderId=${encodeURIComponent(sbResult.order.id)}`, {
        cache: "no-store",
      });
      const json = await res.json();
      if (res.ok && json.order) {
        setSbResult((prev) => (prev ? { ...prev, order: json.order } : null));
        showNotice("ok", `Order ${json.order.order_ref} status: ${json.order.status.toUpperCase()}`);
      }
    } finally {
      setSbStatusBusy(false);
    }
  };

  const handleSandboxSubmitUtr = async () => {
    if (!sbResult?.order?.id || !sbUtr.trim()) return;
    setSbStatusBusy(true);
    try {
      const res = await fetch("/api/payments/submit-utr", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId: sbResult.order.id, utr: sbUtr }),
      });
      const json = await res.json();
      if (!res.ok) {
        showNotice("err", json.error || "Failed to submit UTR");
        return;
      }
      showNotice("ok", `Submitted UTR ${json.customer_submitted_utr}`);
      setSbUtr("");
      await handleSandboxPoll();
      await loadPayments();
    } finally {
      setSbStatusBusy(false);
    }
  };

  const filteredOrders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return (data?.orders || []).filter((o) => {
      if (statusFilter !== "all" && o.status !== statusFilter) return false;
      if (!q) return true;
      return `${o.order_ref} ${o.customer_ref} ${o.customer_email || ""} ${o.utr || ""} ${o.provider}`
        .toLowerCase()
        .includes(q);
    });
  }, [data?.orders, searchQuery, statusFilter]);

  const currency = data?.gateway?.currency || auth.gateway?.currency || "INR";
  const maxDailyMinor = useMemo(
    () => Math.max(100, ...(data?.analytics?.dailyRevenue || []).map((d) => d.amountMinor)),
    [data?.analytics?.dailyRevenue]
  );

  // --- LOADING SCREEN ---
  if (auth.loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--sp-bg)] text-[var(--sp-text)]">
        <div className="border border-[var(--sp-border)] bg-[var(--sp-surface)] px-5 py-3 text-xs font-mono uppercase tracking-wider">
          Initializing SecPay Console...
        </div>
      </div>
    );
  }

  // --- ENV-BASED ADMIN LOGIN SCREEN ---
  if (!auth.authenticated) {
    return (
      <div className="min-h-screen flex flex-col justify-between bg-[var(--sp-bg)] text-[var(--sp-text)] p-4">
        <div className="flex items-center justify-between max-w-md w-full mx-auto pt-4">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-6 w-6 items-center justify-center bg-[var(--sp-royal)] text-white text-xs font-bold">
              S
            </span>
            <span className="text-sm font-bold tracking-tight">SecPay</span>
            <span className="border border-[var(--sp-border)] bg-[var(--sp-surface)] px-1.5 py-0.5 text-[10px] font-mono text-[var(--sp-text-muted)]">
              Made by SoTaNik_AI
            </span>
          </div>
          <button
            onClick={toggleTheme}
            className="inline-flex items-center gap-1.5 border border-[var(--sp-border)] bg-[var(--sp-surface)] px-2.5 py-1 text-xs hover:border-[var(--sp-royal)]"
          >
            {darkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            <span>{darkMode ? "Light" : "Dark"}</span>
          </button>
        </div>

        <div className="max-w-md w-full mx-auto border border-[var(--sp-border)] bg-[var(--sp-surface)] p-6">
          <div className="flex items-center gap-2 border-b border-[var(--sp-border)] pb-3 mb-4">
            <Lock className="h-4 w-4 text-[var(--sp-royal)]" />
            <div>
              <h1 className="text-sm font-bold uppercase tracking-wider">SecPay Admin Sign-In</h1>
              <p className="text-[11px] text-[var(--sp-text-muted)]">
                Environment-backed session authentication
              </p>
            </div>
          </div>

          {!auth.authConfigured && (
            <div className="mb-4 border border-amber-600/40 bg-amber-600/10 p-3 text-xs text-amber-700 dark:text-amber-300">
              Admin credentials are not configured. Set{" "}
              <code className="font-mono">SECPAY_ADMIN_USERNAME</code>,{" "}
              <code className="font-mono">SECPAY_ADMIN_PASSWORD</code>, and{" "}
              <code className="font-mono">SECPAY_SESSION_SECRET</code> in <code className="font-mono">.env.local</code>.
            </div>
          )}

          {loginErr && (
            <div className="mb-4 border border-rose-600/40 bg-rose-600/10 p-2.5 text-xs text-rose-700 dark:text-rose-300">
              {loginErr}
            </div>
          )}

          <form onSubmit={handleLogin} className="space-y-3">
            <div>
              <label htmlFor="secpay-admin-username" className="block text-[11px] font-mono uppercase tracking-wider text-[var(--sp-text-muted)] mb-1">
                Admin Username
              </label>
              <input
                id="secpay-admin-username"
                name="username"
                type="text"
                value={loginUser}
                onChange={(e) => setLoginUser(e.target.value)}
                required
                autoComplete="username"
                placeholder="admin"
                className="w-full border border-[var(--sp-border)] bg-[var(--sp-surface-alt)] px-3 py-2 text-xs focus:border-[var(--sp-royal)] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="secpay-admin-password" className="block text-[11px] font-mono uppercase tracking-wider text-[var(--sp-text-muted)] mb-1">
                Admin Password
              </label>
              <input
                id="secpay-admin-password"
                name="password"
                type="password"
                value={loginPass}
                onChange={(e) => setLoginPass(e.target.value)}
                required
                autoComplete="current-password"
                placeholder="••••••••••••"
                className="w-full border border-[var(--sp-border)] bg-[var(--sp-surface-alt)] px-3 py-2 text-xs focus:border-[var(--sp-royal)] focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={loginBusy || !auth.authConfigured}
              className="w-full bg-[var(--sp-royal)] hover:bg-[var(--sp-royal-hover)] text-white py-2 text-xs font-semibold uppercase tracking-wider transition-colors disabled:opacity-50"
            >
              {loginBusy ? "Verifying..." : "Sign In to Console"}
            </button>
          </form>
        </div>

        <div className="text-center text-[11px] text-[var(--sp-text-muted)] pb-4">
          SecPay Gateway Console · Made by SoTaNik_AI
        </div>
      </div>
    );
  }

  // --- AUTHENTICATED ANALYTICS & OPERATIONS CONSOLE ---
  return (
    <div className="min-h-screen bg-[var(--sp-bg)] text-[var(--sp-text)]">
      {/* Top Bar */}
      <header className="border-b border-[var(--sp-border)] bg-[var(--sp-surface)]">
        <div className="max-w-7xl mx-auto px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2">
              <span className="inline-flex h-6 w-6 items-center justify-center bg-[var(--sp-royal)] text-white text-xs font-bold">
                S
              </span>
              <span className="text-sm font-bold tracking-tight">SecPay</span>
            </div>
            <span className="border border-[var(--sp-border)] bg-[var(--sp-surface-alt)] px-2 py-0.5 text-[10px] font-mono text-[var(--sp-text-muted)]">
              Made by SoTaNik_AI
            </span>
            <span className="border border-blue-600/30 bg-[var(--sp-royal-soft)] px-2 py-0.5 text-[10px] font-mono uppercase text-[var(--sp-royal-text)]">
              Provider: {data?.gateway?.provider || auth.gateway?.provider || "generic"} · {currency}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-[11px] font-mono text-[var(--sp-text-muted)] hidden sm:inline">
              {auth.username}
            </span>
            <button
              onClick={toggleTheme}
              className="inline-flex items-center gap-1.5 border border-[var(--sp-border)] bg-[var(--sp-surface-alt)] px-2.5 py-1.5 text-xs hover:border-[var(--sp-royal)]"
              title="Toggle Light / Dark Theme"
            >
              {darkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              <span>{darkMode ? "Light" : "Dark"}</span>
            </button>
            <button
              onClick={() => void loadPayments()}
              disabled={dataLoading}
              className="inline-flex items-center gap-1.5 border border-[var(--sp-border)] bg-[var(--sp-surface-alt)] px-2.5 py-1.5 text-xs hover:border-[var(--sp-royal)] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${dataLoading ? "animate-spin" : ""}`} />
              <span>Refresh</span>
            </button>
            <button
              onClick={handleLogout}
              disabled={busyKey === "logout"}
              className="inline-flex items-center gap-1.5 border border-[var(--sp-border)] bg-[var(--sp-surface-alt)] px-2.5 py-1.5 text-xs hover:border-rose-500 hover:text-rose-500 disabled:opacity-50"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 py-4 space-y-4">
        {/* Notices / Env Warnings */}
        {!auth.dbConfigured && (
          <div className="border border-amber-600/40 bg-amber-600/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300 flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              Supabase not configured. Set <code className="font-mono">SUPABASE_URL</code> and{" "}
              <code className="font-mono">SUPABASE_SERVICE_ROLE_KEY</code> in <code className="font-mono">.env.local</code> and apply{" "}
              <code className="font-mono">supabase/schema.sql</code>.
            </span>
          </div>
        )}

        {notice && (
          <div
            className={`border px-3 py-2 text-xs flex items-center justify-between ${
              notice.type === "ok"
                ? "border-emerald-600/40 bg-emerald-600/10 text-emerald-700 dark:text-emerald-300"
                : "border-rose-600/40 bg-rose-600/10 text-rose-700 dark:text-rose-300"
            }`}
          >
            <span>{notice.text}</span>
            <button onClick={() => setNotice(null)} className="text-[10px] font-mono uppercase underline">
              Dismiss
            </button>
          </div>
        )}

        {/* KPI Strip */}
        <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          <div className="border border-[var(--sp-border)] bg-[var(--sp-surface)] p-3">
            <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--sp-text-muted)]">
              Total Revenue
            </div>
            <div className="mt-1 text-lg font-bold text-[var(--sp-royal)]">
              {fmtMoney(data?.summary.totalRevenueMinor || 0, currency)}
            </div>
          </div>
          <div className="border border-[var(--sp-border)] bg-[var(--sp-surface)] p-3">
            <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--sp-text-muted)]">
              Confirmed Tx
            </div>
            <div className="mt-1 text-lg font-bold">{data?.summary.totalTransactions || 0}</div>
          </div>
          <div className="border border-[var(--sp-border)] bg-[var(--sp-surface)] p-3">
            <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--sp-text-muted)]">
              Pending Orders
            </div>
            <div className="mt-1 text-lg font-bold">{data?.summary.pendingOrders || 0}</div>
          </div>
          <div className="border border-[var(--sp-border)] bg-[var(--sp-surface)] p-3">
            <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--sp-text-muted)]">
              Late Review
            </div>
            <div className="mt-1 text-lg font-bold text-amber-600 dark:text-amber-400">
              {data?.summary.lateReviewOrders || 0}
            </div>
          </div>
          <div className="border border-[var(--sp-border)] bg-[var(--sp-surface)] p-3 col-span-2 sm:col-span-1">
            <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--sp-text-muted)]">
              Bank Signals
            </div>
            <div className="mt-1 text-lg font-bold">{data?.summary.totalSignals || 0}</div>
          </div>
        </section>

        {/* Analytics Panel */}
        <section className="grid grid-cols-1 lg:grid-cols-3 gap-3">
          <div className="lg:col-span-2 border border-[var(--sp-border)] bg-[var(--sp-surface)] p-4">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <BarChart3 className="h-4 w-4 text-[var(--sp-royal)]" />
                <h2 className="text-xs font-bold uppercase tracking-wider">7-Day Revenue Volume</h2>
              </div>
              <span className="text-[10px] font-mono text-[var(--sp-text-muted)]">UTC DAILY</span>
            </div>
            <div className="grid grid-cols-7 gap-2 items-end h-28 pt-2 border-b border-[var(--sp-border)]">
              {(data?.analytics?.dailyRevenue || []).map((d) => {
                const pct = Math.max(4, Math.round((d.amountMinor / maxDailyMinor) * 100));
                return (
                  <div key={d.date} className="flex flex-col items-center justify-end h-full gap-1 group">
                    <div className="text-[9px] font-mono text-[var(--sp-text-muted)] opacity-0 group-hover:opacity-100">
                      {fmtMoney(d.amountMinor, currency)}
                    </div>
                    <div
                      style={{ height: `${pct}%` }}
                      className="w-full bg-[var(--sp-royal)] opacity-85 group-hover:opacity-100 transition-opacity"
                      title={`${d.date}: ${fmtMoney(d.amountMinor, currency)}`}
                    />
                  </div>
                );
              })}
            </div>
            <div className="grid grid-cols-7 gap-2 mt-1.5">
              {(data?.analytics?.dailyRevenue || []).map((d) => (
                <div key={d.date} className="text-center text-[10px] font-mono text-[var(--sp-text-muted)]">
                  {d.date.slice(5)}
                </div>
              ))}
            </div>
          </div>

          <div className="border border-[var(--sp-border)] bg-[var(--sp-surface)] p-4 flex flex-col justify-between">
            <div>
              <div className="flex items-center gap-2 mb-3">
                <Activity className="h-4 w-4 text-[var(--sp-royal)]" />
                <h2 className="text-xs font-bold uppercase tracking-wider">Verification Channels</h2>
              </div>
              <div className="space-y-2.5 text-xs">
                {[
                  { key: "imap_poller", label: "Gmail / IMAP Poller" },
                  { key: "webhook_hmac", label: "Signed Webhook Push" },
                  { key: "admin_manual", label: "Admin Manual Confirm" },
                ].map((ch) => {
                  const count = data?.analytics?.sourceCounts?.[ch.key] || 0;
                  const total = Math.max(1, data?.summary?.totalTransactions || 0);
                  const pct = Math.round((count / total) * 100);
                  return (
                    <div key={ch.key}>
                      <div className="flex justify-between text-[11px] mb-1">
                        <span>{ch.label}</span>
                        <span className="font-mono text-[var(--sp-text-muted)]">
                          {count} ({pct}%)
                        </span>
                      </div>
                      <div className="h-1.5 w-full bg-[var(--sp-surface-alt)] border border-[var(--sp-border)]">
                        <div className="h-full bg-[var(--sp-royal)]" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="mt-4 pt-3 border-t border-[var(--sp-border)] flex items-center justify-between text-[11px]">
              <span className="text-[var(--sp-text-muted)]">Merchant Invoice Brand</span>
              <span className="font-mono font-semibold">{auth.branding?.merchantName || "Merchant"}</span>
            </div>
          </div>
        </section>

        {/* Tab Navigation + Actions */}
        <section className="border border-[var(--sp-border)] bg-[var(--sp-surface)]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--sp-border)] px-3 py-2 bg-[var(--sp-surface-alt)]">
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  { id: "orders", label: `Orders (${data?.orders?.length || 0})`, icon: ShieldCheck },
                  { id: "transactions", label: `Transactions (${data?.transactions?.length || 0})`, icon: CheckCircle2 },
                  { id: "invoices", label: `Invoices (${data?.invoices?.length || 0})`, icon: FileText },
                  { id: "signals", label: `Bank Signals (${data?.signals?.length || 0})`, icon: Radio },
                  { id: "sandbox", label: "QR Checkout Sandbox", icon: QrCode },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    onClick={() => setActiveTab(tab.id)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border transition-colors ${
                      active
                        ? "bg-[var(--sp-royal)] text-white border-[var(--sp-royal)]"
                        : "bg-[var(--sp-surface)] text-[var(--sp-text-muted)] border-[var(--sp-border)] hover:text-[var(--sp-text)]"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>

            {activeTab === "orders" && (
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="h-3.5 w-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--sp-text-muted)]" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search ref, customer, UTR..."
                    className="border border-[var(--sp-border)] bg-[var(--sp-surface)] pl-8 pr-2.5 py-1 text-xs focus:border-[var(--sp-royal)] focus:outline-none"
                  />
                </div>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="border border-[var(--sp-border)] bg-[var(--sp-surface)] px-2 py-1 text-xs focus:border-[var(--sp-royal)] focus:outline-none"
                >
                  <option value="all">All Statuses</option>
                  <option value="pending">Pending</option>
                  <option value="paid">Paid</option>
                  <option value="late_review">Late Review</option>
                  <option value="expired">Expired</option>
                  <option value="cancelled">Cancelled</option>
                  <option value="refunded">Refunded</option>
                </select>
                <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--sp-text-muted)] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={includeUnpaid}
                    onChange={(e) => setIncludeUnpaid(e.target.checked)}
                    className="accent-[var(--sp-royal)]"
                  />
                  <span>Include unpaid</span>
                </label>
                <button
                  onClick={handleExportCsv}
                  disabled={!data?.orders?.length}
                  className="inline-flex items-center gap-1 border border-[var(--sp-border)] bg-[var(--sp-surface)] px-2.5 py-1 text-xs hover:border-[var(--sp-royal)] disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>CSV</span>
                </button>
              </div>
            )}
          </div>

          {/* TAB: ORDERS */}
          {activeTab === "orders" && (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[var(--sp-border)] bg-[var(--sp-surface-alt)] text-[10px] font-mono uppercase text-[var(--sp-text-muted)]">
                    <th className="px-3 py-2">Order Ref</th>
                    <th className="px-3 py-2">Customer</th>
                    <th className="px-3 py-2">Plan</th>
                    <th className="px-3 py-2">Provider</th>
                    <th className="px-3 py-2">Amount</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">UTR / Action</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredOrders.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-3 py-8 text-center text-[var(--sp-text-muted)]">
                        No payment orders found. Use the QR Checkout Sandbox tab to create a test order.
                      </td>
                    </tr>
                  ) : (
                    filteredOrders.map((o) => {
                      const canConfirm = ["pending", "expired", "late_review"].includes(o.status);
                      return (
                        <tr key={o.id} className="border-b border-[var(--sp-border)] hover:bg-[var(--sp-surface-alt)]">
                          <td className="px-3 py-2 font-mono font-semibold">{o.order_ref}</td>
                          <td className="px-3 py-2">
                            <div>{o.customer_ref}</div>
                            {o.customer_email && (
                              <div className="text-[10px] text-[var(--sp-text-muted)]">{o.customer_email}</div>
                            )}
                          </td>
                          <td className="px-3 py-2 uppercase font-mono">
                            {o.plan_code} ({o.duration_months}M)
                          </td>
                          <td className="px-3 py-2 uppercase font-mono text-[11px]">{o.provider}</td>
                          <td className="px-3 py-2 font-mono font-semibold">
                            {fmtMoney(o.expected_amount_minor, o.currency)}
                          </td>
                          <td className="px-3 py-2">
                            <span
                              className={`inline-block border px-1.5 py-0.5 text-[10px] font-mono uppercase ${
                                STATUS_CLASS[o.status] || ""
                              }`}
                            >
                              {o.status}
                            </span>
                          </td>
                          <td className="px-3 py-2">
                            {canConfirm ? (
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="text"
                                  value={utrInputs[o.id] ?? o.customer_submitted_utr ?? ""}
                                  onChange={(e) =>
                                    setUtrInputs((prev) => ({ ...prev, [o.id]: e.target.value }))
                                  }
                                  placeholder="Enter UTR"
                                  className="w-32 border border-[var(--sp-border)] bg-[var(--sp-surface)] px-2 py-1 text-[11px] font-mono focus:border-[var(--sp-royal)] focus:outline-none"
                                />
                                <button
                                  onClick={() =>
                                    void handleOrderAction(o.id, "confirm", o.customer_submitted_utr || "")
                                  }
                                  disabled={busyKey !== null}
                                  className="bg-[var(--sp-royal)] hover:bg-[var(--sp-royal-hover)] text-white px-2 py-1 text-[10px] font-mono uppercase disabled:opacity-50"
                                >
                                  {busyKey === `confirm:${o.id}` ? "..." : "Confirm"}
                                </button>
                                <button
                                  onClick={() => void handleOrderAction(o.id, "cancel")}
                                  disabled={busyKey !== null}
                                  className="border border-[var(--sp-border)] px-2 py-1 text-[10px] font-mono uppercase hover:border-rose-500 hover:text-rose-500 disabled:opacity-50"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <div className="flex items-center gap-2">
                                <span className="font-mono text-[11px] text-[var(--sp-text-muted)]">
                                  {o.utr || "—"}
                                </span>
                                {o.status === "paid" && (
                                  <button
                                    onClick={() => void handleOrderAction(o.id, "refund")}
                                    disabled={busyKey !== null}
                                    className="border border-[var(--sp-border)] px-2 py-0.5 text-[10px] font-mono uppercase hover:border-rose-500 hover:text-rose-500 disabled:opacity-50"
                                  >
                                    Refund
                                  </button>
                                )}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* TAB: TRANSACTIONS */}
          {activeTab === "transactions" && (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[var(--sp-border)] bg-[var(--sp-surface-alt)] text-[10px] font-mono uppercase text-[var(--sp-text-muted)]">
                    <th className="px-3 py-2">UTR</th>
                    <th className="px-3 py-2">Customer</th>
                    <th className="px-3 py-2">Provider</th>
                    <th className="px-3 py-2">Amount</th>
                    <th className="px-3 py-2">Source</th>
                    <th className="px-3 py-2">Verified At (UTC)</th>
                  </tr>
                </thead>
                <tbody>
                  {(data?.transactions || []).length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-3 py-8 text-center text-[var(--sp-text-muted)]">
                        No verified transactions recorded yet.
                      </td>
                    </tr>
                  ) : (
                    (data?.transactions || []).map((tx) => (
                      <tr key={tx.id} className="border-b border-[var(--sp-border)] hover:bg-[var(--sp-surface-alt)]">
                        <td className="px-3 py-2 font-mono font-semibold">{tx.utr}</td>
                        <td className="px-3 py-2">{tx.customer_ref}</td>
                        <td className="px-3 py-2 uppercase font-mono">{tx.provider}</td>
                        <td className="px-3 py-2 font-mono font-semibold text-[var(--sp-royal)]">
                          {fmtMoney(tx.amount_minor, tx.currency)}
                        </td>
                        <td className="px-3 py-2 font-mono text-[11px]">{tx.verification_source}</td>
                        <td className="px-3 py-2 font-mono text-[11px] text-[var(--sp-text-muted)]">
                          {fmtTime(tx.verified_at)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* TAB: INVOICES */}
          {activeTab === "invoices" && (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[var(--sp-border)] bg-[var(--sp-surface-alt)] text-[10px] font-mono uppercase text-[var(--sp-text-muted)]">
                    <th className="px-3 py-2">Invoice #</th>
                    <th className="px-3 py-2">Customer</th>
                    <th className="px-3 py-2">Plan</th>
                    <th className="px-3 py-2">Amount</th>
                    <th className="px-3 py-2">UTR</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">Issued At</th>
                    <th className="px-3 py-2">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {(data?.invoices || []).length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-3 py-8 text-center text-[var(--sp-text-muted)]">
                        No invoices issued yet.
                      </td>
                    </tr>
                  ) : (
                    (data?.invoices || []).map((inv) => (
                      <tr key={inv.id} className="border-b border-[var(--sp-border)] hover:bg-[var(--sp-surface-alt)]">
                        <td className="px-3 py-2 font-mono font-semibold">{inv.invoice_number}</td>
                        <td className="px-3 py-2">{inv.customer_email || inv.customer_ref}</td>
                        <td className="px-3 py-2 uppercase font-mono">
                          {inv.plan_code} ({inv.duration_months}M)
                        </td>
                        <td className="px-3 py-2 font-mono font-semibold">
                          {fmtMoney(inv.amount_minor, inv.currency)}
                        </td>
                        <td className="px-3 py-2 font-mono text-[11px]">{inv.utr}</td>
                        <td className="px-3 py-2">
                          <span
                            className={`inline-block border px-1.5 py-0.5 text-[10px] font-mono uppercase ${
                              inv.status === "voided"
                                ? "border-rose-600/40 bg-rose-600/10 text-rose-700 dark:text-rose-300"
                                : "border-emerald-600/40 bg-emerald-600/10 text-emerald-700 dark:text-emerald-300"
                            }`}
                          >
                            {inv.status || "issued"}
                          </span>
                        </td>
                        <td className="px-3 py-2 font-mono text-[11px] text-[var(--sp-text-muted)]">
                          {fmtTime(inv.issued_at)}
                        </td>
                        <td className="px-3 py-2 flex items-center gap-2">
                          <a
                            href={`/api/payments/invoice/${inv.id}`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 border border-[var(--sp-border)] px-2 py-1 text-[10px] font-mono uppercase hover:border-[var(--sp-royal)] hover:text-[var(--sp-royal)]"
                          >
                            <span>View</span>
                            <ArrowUpRight className="h-3 w-3" />
                          </a>
                          <button
                            onClick={() => void handleVoidInvoice(inv.id, inv.invoice_number)}
                            disabled={busyKey !== null || inv.status === "voided"}
                            className="inline-flex items-center gap-1 border border-[var(--sp-border)] px-2 py-1 text-[10px] font-mono uppercase hover:border-rose-500 hover:text-rose-500 disabled:opacity-50"
                          >
                            <Trash2 className="h-3 w-3" />
                            <span>{inv.status === "voided" ? "Voided" : "Void"}</span>
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* TAB: BANK SIGNALS */}
          {activeTab === "signals" && (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[var(--sp-border)] bg-[var(--sp-surface-alt)] text-[10px] font-mono uppercase text-[var(--sp-text-muted)]">
                    <th className="px-3 py-2">Received At</th>
                    <th className="px-3 py-2">Source</th>
                    <th className="px-3 py-2">Provider</th>
                    <th className="px-3 py-2">Amount</th>
                    <th className="px-3 py-2">UTR</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">Nonce</th>
                  </tr>
                </thead>
                <tbody>
                  {(data?.signals || []).length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-3 py-8 text-center text-[var(--sp-text-muted)]">
                        No webhook or IMAP signals received yet.
                      </td>
                    </tr>
                  ) : (
                    (data?.signals || []).map((s) => (
                      <tr key={s.id} className="border-b border-[var(--sp-border)] hover:bg-[var(--sp-surface-alt)]">
                        <td className="px-3 py-2 font-mono text-[11px]">{fmtTime(s.received_at)}</td>
                        <td className="px-3 py-2 font-mono">{s.source}</td>
                        <td className="px-3 py-2 uppercase font-mono">{s.provider}</td>
                        <td className="px-3 py-2 font-mono">
                          {s.amount_minor ? fmtMoney(s.amount_minor, currency) : "—"}
                        </td>
                        <td className="px-3 py-2 font-mono">{s.utr || "—"}</td>
                        <td className="px-3 py-2">
                          <span
                            className={`inline-block border px-1.5 py-0.5 text-[10px] font-mono uppercase ${
                              STATUS_CLASS[s.status] || ""
                            }`}
                          >
                            {s.status}
                          </span>
                        </td>
                        <td className="px-3 py-2 font-mono text-[10px] text-[var(--sp-text-muted)]">
                          {s.nonce.slice(0, 14)}...
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* TAB: QR CHECKOUT SANDBOX */}
          {activeTab === "sandbox" && (
            <div className="p-4 grid grid-cols-1 lg:grid-cols-2 gap-4">
              <form onSubmit={handleSandboxCreate} className="space-y-3 border border-[var(--sp-border)] p-4 bg-[var(--sp-surface-alt)]">
                <div className="text-xs font-bold uppercase tracking-wider border-b border-[var(--sp-border)] pb-2">
                  Create Cross-Platform QR Order
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[10px] font-mono uppercase text-[var(--sp-text-muted)] mb-1">
                      Customer Ref
                    </label>
                    <input
                      type="text"
                      value={sbCustomer}
                      onChange={(e) => setSbCustomer(e.target.value)}
                      required
                      className="w-full border border-[var(--sp-border)] bg-[var(--sp-surface)] px-2.5 py-1.5 text-xs focus:border-[var(--sp-royal)] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-mono uppercase text-[var(--sp-text-muted)] mb-1">
                      Customer Email (Optional)
                    </label>
                    <input
                      type="email"
                      value={sbEmail}
                      onChange={(e) => setSbEmail(e.target.value)}
                      placeholder="customer@example.com"
                      className="w-full border border-[var(--sp-border)] bg-[var(--sp-surface)] px-2.5 py-1.5 text-xs focus:border-[var(--sp-royal)] focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[10px] font-mono uppercase text-[var(--sp-text-muted)] mb-1">
                      Provider Format
                    </label>
                    <select
                      value={sbProvider}
                      onChange={(e) => setSbProvider(e.target.value)}
                      className="w-full border border-[var(--sp-border)] bg-[var(--sp-surface)] px-2.5 py-1.5 text-xs focus:border-[var(--sp-royal)] focus:outline-none"
                    >
                      <option value="generic">Generic UPI (All Apps)</option>
                      <option value="fampay">FamPay</option>
                      <option value="gpay">Google Pay</option>
                      <option value="phonepe">PhonePe</option>
                      <option value="paytm">Paytm</option>
                      <option value="hdfc">HDFC</option>
                      <option value="icici">ICICI</option>
                      <option value="sbi">SBI</option>
                      <option value="axis">Axis</option>
                      <option value="custom">Custom Template</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-mono uppercase text-[var(--sp-text-muted)] mb-1">
                      Plan
                    </label>
                    <select
                      value={sbPlan}
                      onChange={(e) => setSbPlan(e.target.value)}
                      className="w-full border border-[var(--sp-border)] bg-[var(--sp-surface)] px-2.5 py-1.5 text-xs focus:border-[var(--sp-royal)] focus:outline-none"
                    >
                      <option value="starter">Starter (₹499/mo)</option>
                      <option value="pro">Pro (₹1,499/mo)</option>
                      <option value="enterprise">Enterprise (₹2,999/mo)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-mono uppercase text-[var(--sp-text-muted)] mb-1">
                      Months
                    </label>
                    <select
                      value={sbMonths}
                      onChange={(e) => setSbMonths(Number(e.target.value))}
                      className="w-full border border-[var(--sp-border)] bg-[var(--sp-surface)] px-2.5 py-1.5 text-xs focus:border-[var(--sp-royal)] focus:outline-none"
                    >
                      <option value={1}>1 Month</option>
                      <option value={3}>3 Months (-5%)</option>
                      <option value={6}>6 Months (-10%)</option>
                      <option value={12}>12 Months (-15%)</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-[10px] font-mono uppercase text-[var(--sp-text-muted)] mb-1">
                    Custom Amount Override (Optional, e.g. 99.00)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="1"
                    value={sbCustomAmount}
                    onChange={(e) => setSbCustomAmount(e.target.value)}
                    placeholder="Leave empty to use plan pricing"
                    className="w-full border border-[var(--sp-border)] bg-[var(--sp-surface)] px-2.5 py-1.5 text-xs focus:border-[var(--sp-royal)] focus:outline-none"
                  />
                </div>

                <button
                  type="submit"
                  disabled={sbBusy}
                  className="bg-[var(--sp-royal)] hover:bg-[var(--sp-royal-hover)] text-white px-4 py-2 text-xs font-semibold uppercase tracking-wider disabled:opacity-50"
                >
                  {sbBusy ? "Generating QR..." : "Generate Payment QR"}
                </button>
              </form>

              <div className="border border-[var(--sp-border)] p-4 bg-[var(--sp-surface-alt)] flex flex-col justify-between">
                {!sbResult ? (
                  <div className="h-full flex items-center justify-center text-xs text-[var(--sp-text-muted)] py-12">
                    Generate an order on the left to preview the live QR code, URI, and UTR verification flow.
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between border-b border-[var(--sp-border)] pb-2">
                      <div>
                        <div className="text-xs font-mono font-bold">{sbResult.order.order_ref}</div>
                        <div className="text-[11px] text-[var(--sp-text-muted)]">
                          {fmtMoney(sbResult.order.expected_amount_minor, sbResult.order.currency)} ·{" "}
                          {sbResult.order.provider.toUpperCase()}
                        </div>
                      </div>
                      <span
                        className={`border px-2 py-0.5 text-[10px] font-mono uppercase ${
                          STATUS_CLASS[sbResult.order.status] || ""
                        }`}
                      >
                        {sbResult.order.status}
                      </span>
                    </div>

                    <div className="flex flex-col sm:flex-row gap-4 items-center">
                      <img
                        src={sbResult.qrDataUrl}
                        alt="SecPay QR"
                        width={160}
                        height={160}
                        className="border border-[var(--sp-border)] bg-white p-1"
                      />
                      <div className="flex-1 space-y-2 w-full">
                        <div className="text-[10px] font-mono uppercase text-[var(--sp-text-muted)]">
                          QR Payment URI
                        </div>
                        <div className="border border-[var(--sp-border)] bg-[var(--sp-surface)] p-2 text-[10px] font-mono break-all">
                          {sbResult.order.qr_uri}
                        </div>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              void navigator.clipboard.writeText(sbResult.order.qr_uri);
                              showNotice("ok", "Copied QR URI");
                            }}
                            className="inline-flex items-center gap-1 border border-[var(--sp-border)] bg-[var(--sp-surface)] px-2.5 py-1 text-[11px] hover:border-[var(--sp-royal)]"
                          >
                            <Copy className="h-3 w-3" />
                            <span>Copy URI</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleSandboxPoll()}
                            disabled={sbStatusBusy}
                            className="inline-flex items-center gap-1 border border-[var(--sp-border)] bg-[var(--sp-surface)] px-2.5 py-1 text-[11px] hover:border-[var(--sp-royal)] disabled:opacity-50"
                          >
                            <RefreshCw className={`h-3 w-3 ${sbStatusBusy ? "animate-spin" : ""}`} />
                            <span>Check Status</span>
                          </button>
                        </div>
                      </div>
                    </div>

                    <div className="pt-2 border-t border-[var(--sp-border)] flex gap-2">
                      <input
                        type="text"
                        value={sbUtr}
                        onChange={(e) => setSbUtr(e.target.value)}
                        placeholder="Submit customer UTR (10-32 chars)"
                        className="flex-1 border border-[var(--sp-border)] bg-[var(--sp-surface)] px-2.5 py-1.5 text-xs font-mono focus:border-[var(--sp-royal)] focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => void handleSandboxSubmitUtr()}
                        disabled={sbStatusBusy || !sbUtr.trim()}
                        className="bg-[var(--sp-royal)] hover:bg-[var(--sp-royal-hover)] text-white px-3 py-1.5 text-xs font-mono uppercase disabled:opacity-50"
                      >
                        Submit UTR
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
