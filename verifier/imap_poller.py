#!/usr/bin/env python3
"""
SecPay — Cross-Platform Gmail / IMAP Payment Verifier
Made by SoTaNik_AI

Polls any IMAP mailbox (Gmail App Password, Fastmail, Proton Bridge, custom IMAP)
for incoming UPI / bank credit alerts across FamPay, GPay, PhonePe, Paytm, HDFC,
ICICI, SBI, Axis, or custom alert formats, and dispatches HMAC-SHA256 signed
webhooks to SecPay's `/api/payments/webhook` endpoint.

Zero account-specific credentials are stored in this file; configure via env vars.
"""

import email
import hashlib
import hmac
import imaplib
import json
import os
import re
import secrets
import time
import urllib.error
import urllib.request
from email.header import decode_header

WEBHOOK_URL = os.environ.get("SECPAY_WEBHOOK_URL", "").strip()
HMAC_SECRET = os.environ.get("SECPAY_WEBHOOK_HMAC_SECRET", "").strip()
PROVIDER = os.environ.get("SECPAY_PROVIDER", "generic").strip().lower() or "generic"

IMAP_HOST = os.environ.get("IMAP_HOST", "imap.gmail.com").strip()
IMAP_PORT = int(os.environ.get("IMAP_PORT", "993"))
IMAP_USER = os.environ.get("IMAP_USER", "").strip()
IMAP_PASS = os.environ.get("IMAP_PASS", "").strip()
IMAP_FOLDER = os.environ.get("IMAP_FOLDER", "INBOX").strip()
POLL_SECONDS = max(5, int(os.environ.get("IMAP_POLL_SECONDS", "12")))

SENDER_FILTERS = [
    s.strip().lower()
    for s in os.environ.get("IMAP_SENDER_FILTER", "").split(",")
    if s.strip()
]
SUBJECT_FILTERS = [
    s.strip().lower()
    for s in os.environ.get(
        "IMAP_SUBJECT_FILTER", "credited,received,upi,payment,transaction"
    ).split(",")
    if s.strip()
]

CUSTOM_AMOUNT_RE = os.environ.get("IMAP_AMOUNT_REGEX", "").strip()
CUSTOM_UTR_RE = os.environ.get("IMAP_UTR_REGEX", "").strip()

DEFAULT_AMOUNT_PATTERNS = [
    r"(?:rs\.?|inr|₹)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)",
    r"amount\s*(?:of|:)?\s*(?:rs\.?|inr|₹)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)",
    r"credited\s*(?:with|by)?\s*(?:rs\.?|inr|₹)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)",
]

DEFAULT_UTR_PATTERNS = [
    r"(?:utr|upi\s*ref(?:\s*no)?|ref(?:erence)?\s*(?:id|no)?|txn\s*id|transaction\s*id)\s*[:#\-]?\s*([A-Z0-9]{10,32})",
    r"\b([0-9]{12})\b",
]


def decode_mime_header(value: str) -> str:
    if not value:
        return ""
    parts = decode_header(value)
    out = []
    for chunk, enc in parts:
        if isinstance(chunk, bytes):
            out.append(chunk.decode(enc or "utf-8", errors="replace"))
        else:
            out.append(chunk)
    return "".join(out)


def extract_email_body(msg: email.message.Message) -> str:
    texts = []
    if msg.is_multipart():
        for part in msg.walk():
            ctype = part.get_content_type()
            if ctype in ("text/plain", "text/html"):
                payload = part.get_payload(decode=True)
                if payload:
                    charset = part.get_content_charset() or "utf-8"
                    raw = payload.decode(charset, errors="replace")
                    if ctype == "text/html":
                        raw = re.sub(r"<[^>]+>", " ", raw)
                    texts.append(raw)
    else:
        payload = msg.get_payload(decode=True)
        if payload:
            charset = msg.get_content_charset() or "utf-8"
            raw = payload.decode(charset, errors="replace")
            raw = re.sub(r"<[^>]+>", " ", raw)
            texts.append(raw)
    return re.sub(r"\s+", " ", " ".join(texts)).strip()


def parse_payment_signal(subject: str, body: str):
    blob = f"{subject} {body}"

    amount_patterns = ([CUSTOM_AMOUNT_RE] if CUSTOM_AMOUNT_RE else []) + DEFAULT_AMOUNT_PATTERNS
    amount_minor = None
    for pat in amount_patterns:
        m = re.search(pat, blob, re.IGNORECASE)
        if m:
            num_str = m.group(1).replace(",", "")
            try:
                amount_minor = int(round(float(num_str) * 100))
                if amount_minor > 0:
                    break
            except ValueError:
                continue

    utr_patterns = ([CUSTOM_UTR_RE] if CUSTOM_UTR_RE else []) + DEFAULT_UTR_PATTERNS
    utr = None
    for pat in utr_patterns:
        m = re.search(pat, blob, re.IGNORECASE)
        if m:
            candidate = re.sub(r"\s+", "", m.group(1)).upper()
            if re.match(r"^[A-Z0-9]{10,32}$", candidate):
                utr = candidate
                break

    order_match = re.search(r"\b([A-Z]{2,6}-[A-F0-9]{6,12})\b", blob, re.IGNORECASE)
    order_ref = order_match.group(1).upper() if order_match else None

    return amount_minor, utr, order_ref


def send_signed_webhook(amount_minor: int, utr: str, order_ref: str | None, raw_hash: str):
    ts = str(int(time.time()))
    nonce = secrets.token_hex(16)
    payload_dict = {
        "amount_minor": amount_minor,
        "utr": utr,
        "provider": PROVIDER,
        "source": "imap_poller",
        "raw_signal_hash": raw_hash,
    }
    if order_ref:
        payload_dict["order_ref"] = order_ref

    raw_body = json.dumps(payload_dict, separators=(",", ":"))
    sig_input = f"{ts}.{nonce}.{raw_body}".encode("utf-8")
    signature = hmac.new(HMAC_SECRET.encode("utf-8"), sig_input, hashlib.sha256).hexdigest()

    req = urllib.request.Request(
        WEBHOOK_URL,
        data=raw_body.encode("utf-8"),
        method="POST",
        headers={
            "Content-Type": "application/json",
            "X-SecPay-Timestamp": ts,
            "X-SecPay-Nonce": nonce,
            "X-SecPay-Signature": signature,
        },
    )
    with urllib.request.urlopen(req, timeout=12) as resp:
        return resp.status, resp.read().decode("utf-8", errors="replace")


def poll_once():
    mail = imaplib.IMAP4_SSL(IMAP_HOST, IMAP_PORT)
    try:
        mail.login(IMAP_USER, IMAP_PASS)
        mail.select(IMAP_FOLDER)
        status, data = mail.search(None, "UNSEEN")
        if status != "OK" or not data or not data[0]:
            return

        for msg_id in data[0].split():
            st, msg_data = mail.fetch(msg_id, "(RFC822)")
            if st != "OK" or not msg_data or not msg_data[0]:
                continue
            raw_bytes = msg_data[0][1]
            if not isinstance(raw_bytes, bytes):
                continue

            msg = email.message_from_bytes(raw_bytes)
            sender = decode_mime_header(msg.get("From", "")).lower()
            subject = decode_mime_header(msg.get("Subject", ""))

            if SENDER_FILTERS and not any(f in sender for f in SENDER_FILTERS):
                continue
            if SUBJECT_FILTERS and not any(f in subject.lower() for f in SUBJECT_FILTERS):
                continue

            body = extract_email_body(msg)
            amount_minor, utr, order_ref = parse_payment_signal(subject, body)
            if not amount_minor or not utr:
                continue

            raw_hash = hashlib.sha256(raw_bytes).hexdigest()
            try:
                code, resp_text = send_signed_webhook(amount_minor, utr, order_ref, raw_hash)
                print(f"[SecPay Verifier] Dispatched UTR={utr} amount_minor={amount_minor} -> HTTP {code}: {resp_text[:160]}")
            except urllib.error.HTTPError as e:
                print(f"[SecPay Verifier] Webhook HTTP {e.code} for UTR={utr}: {e.read().decode('utf-8', errors='replace')[:160]}")
            except Exception as exc:
                print(f"[SecPay Verifier] Webhook dispatch error for UTR={utr}: {exc}")
    finally:
        try:
            mail.logout()
        except Exception:
            pass


def main():
    missing = [
        name
        for name, val in [
            ("SECPAY_WEBHOOK_URL", WEBHOOK_URL),
            ("SECPAY_WEBHOOK_HMAC_SECRET", HMAC_SECRET),
            ("IMAP_USER", IMAP_USER),
            ("IMAP_PASS", IMAP_PASS),
        ]
        if not val
    ]
    if missing:
        raise SystemExit(f"[SecPay Verifier] Missing required env vars: {', '.join(missing)}")

    print(f"[SecPay Verifier] Polling {IMAP_HOST}:{IMAP_PORT} ({IMAP_FOLDER}) every {POLL_SECONDS}s for provider={PROVIDER}")
    while True:
        try:
            poll_once()
        except Exception as exc:
            print(f"[SecPay Verifier] Poll cycle error: {exc}")
        time.sleep(POLL_SECONDS)


if __name__ == "__main__":
    main()
