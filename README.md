# SecPay

![SecPay](https://img.shields.io/badge/SecPay-Payment%20Gateway-1D4ED8?style=flat-square)
![Made by SoTaNik_AI](https://img.shields.io/badge/Made%20by-SoTaNik__AI-0F172A?style=flat-square)
![Cross Platform](https://img.shields.io/badge/QR%20Providers-Generic%20%7C%20FamPay%20%7C%20GPay%20%7C%20PhonePe%20%7C%20Paytm%20%7C%20Banks-2563EB?style=flat-square)
![Theme](https://img.shields.io/badge/Console%20Theme-Royal%20Blue%20%26%20Grey%20(Light%20%2F%20Dark)-475569?style=flat-square)

**SecPay** is a standalone, cross-platform QR & UPI payment gateway with an analytics console, automated Gmail/IMAP & webhook verification, and customizable merchant invoicing.

---

## Payment & Verification Flow

```mermaid
flowchart LR
    A["1. Admin / Checkout<br/>Creates QR Order"] --> B["2. Customer Scans QR<br/>Any Supported App"]
    B --> C["3. Bank / App Alert<br/>Sent to Gmail or Webhook"]
    C --> D["4. SecPay Verifier<br/>Signs & Verifies UTR"]
    D --> E["5. Atomic Confirmation<br/>Ledger + Custom Invoice"]
```

---

## Console Workspace Overview

| Section | Badge / Control | What It Does |
| :--- | :--- | :--- |
| **Admin Sign-In** | `ENV AUTH` `LOCKED` | Protects the gateway console using your own environment username, password, and session signing secret. |
| **Top Utility Bar** | `PROVIDER` `LIGHT / DARK` `REFRESH` `SIGN OUT` | Displays the active payment provider & currency, switches between Light and Dark modes, refreshes live data, and ends the session. |
| **KPI & Analytics Strip** | `REVENUE` `7-DAY CHART` `CHANNEL SPLIT` | Shows Total Revenue, Confirmed Transactions, Pending Orders, Late Review count, Bank Signals, 7-day daily volume, and verification channel share. |
| **Orders Tab** | `SEARCH` `FILTER` `CONFIRM` `CANCEL` `REFUND` `CSV` | Manage pending, paid, expired, and late-review orders, enter/confirm UTRs manually, issue refunds, and export CSVs. |
| **Transactions Tab** | `IMMUTABLE LEDGER` | Displays every verified payment with unique UTR, provider, amount, and verification source. |
| **Invoices Tab** | `VIEW RECEIPT` `DELETE` | Opens printable merchant-branded HTML receipts and manages issued sequential invoices. |
| **Bank Signals Tab** | `REPLAY PROTECTED` | Audits every incoming IMAP or webhook credit signal with nonce and match status. |
| **QR Checkout Sandbox** | `CREATE QR` `COPY URI` `CHECK STATUS` `SUBMIT UTR` | Test generating live cross-platform QR codes for any provider or custom amount and verify the full payment flow. |

---

## Configuration Checklist

Copy the template environment file into a local environment file and fill in your own values. **No account-specific keys or personal credentials are included.**

### 1. Admin Console Security

| Variable | Badge | Purpose |
| :--- | :--- | :--- |
| `SECPAY_ADMIN_USERNAME` | `REQUIRED` | Username used to sign into the SecPay Admin Console. |
| `SECPAY_ADMIN_PASSWORD_HASH` | `RECOMMENDED` | Salted `scrypt` password hash (`scrypt$salt$hash`) verified safely on login. |
| `SECPAY_ADMIN_PASSWORD` | `FALLBACK` | Plaintext password fallback if `SECPAY_ADMIN_PASSWORD_HASH` is not set. |
| `SECPAY_SESSION_SECRET` | `REQUIRED` | Random secret (16+ characters) used to sign admin session cookies. |

### 2. Database Setup

| Variable | Badge | Purpose |
| :--- | :--- | :--- |
| `SUPABASE_URL` | `REQUIRED` | Your Supabase project URL. |
| `SUPABASE_SERVICE_ROLE_KEY` | `REQUIRED` | Service role key used by SecPay server routes and atomic confirmation. |

> **Database Initialization:** Run the SQL schema file located in the `supabase` folder inside your Supabase SQL Editor once before starting the console.

### 3. Configuring Your QR Payment Gateway Endpoint

SecPay is **cross-platform** and works with **any** UPI VPA or bank QR endpoint — not tied to a single app.

| Variable | Badge | Purpose |
| :--- | :--- | :--- |
| `SECPAY_PROVIDER` | `SELECTOR` | Choose one of: `generic`, `fampay`, `gpay`, `phonepe`, `paytm`, `hdfc`, `icici`, `sbi`, `axis`, or `custom`. |
| `SECPAY_UPI_ID` | `REQUIRED` | Your merchant VPA / UPI handle (for example, your business handle at your bank or app). |
| `SECPAY_PAYEE_NAME` | `LABEL` | Display name shown inside the customer's payment app when scanning the QR. |
| `SECPAY_CURRENCY` | `DEFAULT: INR` | Currency label displayed on orders, analytics, and invoices. |
| `SECPAY_ORDER_PREFIX` | `DEFAULT: SP` | Short prefix for generated order reference IDs. |
| `SECPAY_ORDER_TTL_MINUTES` | `DEFAULT: 15` | Expiration window for pending QR orders before moving to Late Review. |
| `SECPAY_WEBHOOK_HMAC_SECRET` | `REQUIRED` | Secret key shared between the SecPay server and your IMAP/webhook verifier. |
| `SECPAY_CUSTOM_QR_TEMPLATE` | `OPTIONAL` | Custom URI format when `SECPAY_PROVIDER` is set to `custom`, using `{upi_id}`, `{payee_name}`, `{amount}`, `{currency}`, `{order_ref}`, and `{note}`. |

**How to switch platforms:**
- Use `generic` for universal QR codes accepted by **FamPay, Google Pay, PhonePe, Paytm, BHIM, HDFC, ICICI, SBI, and Axis**.
- Set `SECPAY_PROVIDER` to a specific app (`gpay`, `phonepe`, `paytm`, `fampay`) or `custom` if your gateway requires a custom deep-link format.

### 4. Configuring Gmail / IMAP Credentials for Auto-Verification

The standalone verifier in the `verifier` folder watches your bank/app alert emails and sends signed verification signals to SecPay.

| Variable | Badge | Purpose |
| :--- | :--- | :--- |
| `SECPAY_WEBHOOK_URL` | `REQUIRED` | Public URL of your SecPay webhook endpoint (`/api/payments/webhook`). |
| `IMAP_HOST` | `DEFAULT: imap.gmail.com` | IMAP server address (works with Gmail or any standard IMAP provider). |
| `IMAP_PORT` | `DEFAULT: 993` | Secure SSL IMAP port. |
| `IMAP_USER` | `REQUIRED` | Email address receiving bank / UPI credit alerts. |
| `IMAP_PASS` | `REQUIRED` | **16-character Gmail App Password** (do not use your regular Gmail login password). |
| `IMAP_FOLDER` | `DEFAULT: INBOX` | Mailbox folder to watch for unread payment alerts. |
| `IMAP_POLL_SECONDS` | `DEFAULT: 12` | How often the verifier checks for new payment alert emails. |
| `IMAP_SENDER_FILTER` | `REQUIRED` | Comma-separated trusted bank/app sender addresses or domains (exact match; poller refuses to start without it). |
| `IMAP_REQUIRE_AUTH` | `DEFAULT: true` | Requires `dkim=pass` or `dmarc=pass` in `Authentication-Results` before accepting any alert email. |
| `IMAP_SUBJECT_FILTER` | `OPTIONAL` | Comma-separated subject keywords (default: `credited,received,upi,payment,transaction`). |
| `IMAP_AMOUNT_REGEX` | `OPTIONAL` | Custom extraction pattern if your bank uses a non-standard email layout. |
| `IMAP_UTR_REGEX` | `OPTIONAL` | Custom reference ID pattern if your bank uses a non-standard UTR label. |

**Gmail App Password Setup Flow:**
1. Open your Google Account **Security** settings.
2. Enable **2-Step Verification**.
3. Open **App Passwords**, create a new app password labeled `SecPay Verifier`, and paste the 16-character password into `IMAP_PASS`.

### 5. Customizing Merchant Invoices (White-Label)

Invoices generated by SecPay **do not contain SoTaNik_AI branding or logos**. Everything on the receipt is controlled by your own merchant settings:

| Variable | Badge | Purpose |
| :--- | :--- | :--- |
| `SECPAY_MERCHANT_NAME` | `BRANDING` | Your business or organization name printed at the top and footer of every invoice. |
| `SECPAY_MERCHANT_SUBTITLE` | `BRANDING` | Subtitle under your business name on the invoice header. |
| `SECPAY_MERCHANT_LOGO_URL` | `OPTIONAL` | Direct HTTPS link to your own logo image (omitted cleanly if left blank). |
| `SECPAY_SUPPORT_EMAIL` | `OPTIONAL` | Your billing support email displayed in the invoice footer. |
| `SECPAY_INVOICE_PREFIX` | `DEFAULT: INV` | Prefix for sequential invoice numbers. |
| `RESEND_API_KEY` | `OPTIONAL` | Enables automatic email delivery of paid invoices to customers. |
| `RESEND_FROM_EMAIL` | `OPTIONAL` | Sender address used for emailed receipts. |

---

## Security Architecture Summary

- `ENV-BASED ADMIN AUTH` — Credentials live only in server environment variables and are checked with timing-safe comparison.
- `SIGNED HTTPONLY COOKIES` — Admin sessions cannot be read by browser scripts and expire automatically.
- `HMAC + NONCE REPLAY GUARD` — Every webhook and IMAP verification signal requires a valid HMAC signature, fresh timestamp, and unique nonce.
- `ATOMIC LEDGER LOCKING` — Payment confirmation uses row-level database locking and global UTR uniqueness to prevent double-crediting.
- `STRICT DATABASE RLS` — All database tables restrict access to the server's service role only.

---

Made by **SoTaNik_AI**
