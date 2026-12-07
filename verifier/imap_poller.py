#!/usr/bin/env python3
"""
SecPay — Hardened Cross-Platform Gmail / IMAP Payment Verifier
Made by SoTaNik_AI

Security controls:
  - Requires explicit IMAP_SENDER_FILTER (exact sender address or domain; refuses to start if empty)
  - Verifies Authentication-Results (requires dkim=pass or dmarc=pass)
  - Uses BODY.PEEK[] and marks \\Seen only after HTTP 2xx webhook confirmation
  - Caps HTML/text body at 200 KB and uses html.parser (no quadratic regex DoS)
  - Enforces 30s IMAP socket timeout and HMAC-SHA256 signed webhook delivery
"""

import email
import email.utils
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
from html.parser import HTMLParser

WEBHOOK_URL = os.environ.get("SECPAY_WEBHOOK_URL", "").strip()
HMAC_SECRET = os.environ.get("SECPAY_WEBHOOK_HMAC_SECRET", "").strip()
PROVIDER = os.environ.get("SECPAY_PROVIDER", "generic").strip().lower() or "generic"

IMAP_HOST = os.environ.get("IMAP_HOST", "imap.gmail.com").strip()
IMAP_PORT = int(os.environ.get("IMAP_PORT", "993"))
IMAP_USER = os.environ.get("IMAP_USER", "").strip()
IMAP_PASS = os.environ.get("IMAP_PASS", "").strip()
IMAP_FOLDER = os.environ.get("IMAP_FOLDER", "INBOX").strip()
POLL_SECONDS = max(5, int(os.environ.get("IMAP_POLL_SECONDS", "12")))
IMAP_TIMEOUT_SECONDS = 30
MAX_BODY_BYTES = 200_000

REQUIRE_AUTH_PASS = os.environ.get("IMAP_REQUIRE_AUTH", "true").strip().lower() not in ("0", "false", "no")

SENDER_ALLOWLIST = [
    s.strip().lower().lstrip("@")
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


class _TextExtractor(HTMLParser):
    def __init__(self):
        super().__init__()
        self._chunks: list[str] = []
        self._skip = False

    def handle_starttag(self, tag, attrs):
        if tag.lower() in ("script", "style"):
            self._skip = True

    def handle_endtag(self, tag):
        if tag.lower() in ("script", "style"):
            self._skip = False

    def handle_data(self, data):
        if not self._skip and data:
            self._chunks.append(data)

    def get_text(self) -> str:
        return " ".join(self._chunks)


def strip_html_safe(raw: str) -> str:
    parser = _TextExtractor()
    try:
        parser.feed(raw[:MAX_BODY_BYTES])
        parser.close()
        return parser.get_text()
    except Exception:
        return raw[:MAX_BODY_BYTES]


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


def is_sender_allowed(from_header: str) -> bool:
    _, addr = email.utils.parseaddr(from_header or "")
    addr = addr.strip().lower()
    if "@" not in addr:
        return False
    domain = addr.split("@", 1)[1]
    for allowed in SENDER_ALLOWLIST:
        if "@" in allowed:
            if addr == allowed:
                return True
        else:
            if domain == allowed or domain.endswith(f".{allowed}"):
                return True
    return False


def has_passing_email_auth(msg: email.message.Message) -> bool:
    if not REQUIRE_AUTH_PASS:
        return True
    headers = msg.get_all("Authentication-Results", [])
    if not headers:
        return False
    joined = " ".join(headers).lower()
    return bool(re.search(r"\b(?:dkim|dmarc)=pass\b", joined))


def extract_email_body(msg: email.message.Message) -> str:
    texts = []
    total = 0
    if msg.is_multipart():
        for part in msg.walk():
            if total >= MAX_BODY_BYTES:
                break
            ctype = part.get_content_type()
            if ctype in ("text/plain", "text/html"):
                payload = part.get_payload(decode=True)
                if payload:
                    payload = payload[: MAX_BODY_BYTES - total]
                    total += len(payload)
                    charset = part.get_content_charset() or "utf-8"
                    raw = payload.decode(charset, errors="replace")
                    texts.append(strip_html_safe(raw) if ctype == "text/html" else raw)
    else:
        payload = msg.get_payload(decode=True)
        if payload:
            payload = payload[:MAX_BODY_BYTES]
            charset = msg.get_content_charset() or "utf-8"
            raw = payload.decode(charset, errors="replace")
            texts.append(strip_html_safe(raw) if msg.get_content_type() == "text/html" else raw)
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
    mail = imaplib.IMAP4_SSL(IMAP_HOST, IMAP_PORT, timeout=IMAP_TIMEOUT_SECONDS)
    try:
        mail.login(IMAP_USER, IMAP_PASS)
        mail.select(IMAP_FOLDER)
        status, data = mail.search(None, "UNSEEN")
        if status != "OK" or not data or not data[0]:
            return

        for msg_id in data[0].split():
            # Use BODY.PEEK[] so email stays UNSEEN unless webhook succeeds
            st, msg_data = mail.fetch(msg_id, "(BODY.PEEK[])")
            if st != "OK" or not msg_data or not msg_data[0]:
                continue
            raw_bytes = msg_data[0][1]
            if not isinstance(raw_bytes, bytes):
                continue

            msg = email.message_from_bytes(raw_bytes)
            from_header = decode_mime_header(msg.get("From", ""))
            subject = decode_mime_header(msg.get("Subject", ""))

            if not is_sender_allowed(from_header):
                continue
            if not has_passing_email_auth(msg):
                print(f"[SecPay Verifier] Rejected unauthenticated email from {from_header}")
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
                if 200 <= code < 300:
                    mail.store(msg_id, "+FLAGS", "\\Seen")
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
            ("IMAP_SENDER_FILTER", SENDER_ALLOWLIST),
        ]
        if not val
    ]
    if missing:
        raise SystemExit(
            f"[SecPay Verifier] Missing required env vars: {', '.join(missing)}. "
            "IMAP_SENDER_FILTER must list trusted bank/UPI sender addresses or domains."
        )

    print(
        f"[SecPay Verifier] Polling {IMAP_HOST}:{IMAP_PORT} ({IMAP_FOLDER}) every {POLL_SECONDS}s "
        f"| allowlist={SENDER_ALLOWLIST} | auth_check={REQUIRE_AUTH_PASS}"
    )
    while True:
        try:
            poll_once()
        except Exception as exc:
            print(f"[SecPay Verifier] Poll cycle error: {exc}")
        time.sleep(POLL_SECONDS)


if __name__ == "__main__":
    main()
