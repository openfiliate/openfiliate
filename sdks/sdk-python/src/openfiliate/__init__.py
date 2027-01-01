"""Official OpenFiliate Python Server SDK (Python 3.9+, no runtime dependencies).

Thread-safe synchronous calls via stdlib ``urllib.request``, ``Idempotency-Key`` on writes,
first-party Safari ITP cookie parsing, and raw-bytes constant-time ``OpenFiliate-Signature`` HMAC-SHA256 webhook verification.
"""

from __future__ import annotations

import hashlib
import hmac
import http.client
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Any, Dict, Mapping, Optional, Union


class OpenFiliateError(Exception):
    """Base error raised by the OpenFiliate Python SDK."""


class OpenFiliateApiError(OpenFiliateError):
    """Raised when the OpenFiliate HTTP API returns a non-2xx status code.

    Besides ``status`` and the raw ``body`` it carries the API's ``code``, ``api_message``,
    ``request_id`` (quote it to support) and ``doc_url`` when the body has them.
    """

    def __init__(self, status: int, method: str, path: str, body: str, request_id: Optional[str] = None) -> None:
        super().__init__(f"OpenFiliate API {method} {path} failed ({status}): {body}")
        self.status = status
        self.method = method
        self.path = path
        self.body = body
        self.code: str = f"http_{status}"
        self.api_message: str = body
        self.request_id: Optional[str] = request_id
        self.doc_url: Optional[str] = None
        try:
            parsed = json.loads(body) if body else None
        except ValueError:
            parsed = None
        err = parsed.get("error") if isinstance(parsed, dict) else None
        if isinstance(err, dict):
            if isinstance(err.get("code"), str):
                self.code = err["code"]
            if isinstance(err.get("message"), str):
                self.api_message = err["message"]
            if isinstance(err.get("request_id"), str):
                self.request_id = err["request_id"]
            if isinstance(err.get("doc_url"), str):
                self.doc_url = err["doc_url"]


class OpenFiliateSignatureError(OpenFiliateError):
    """Raised when an inbound OpenFiliate-Signature header fails verification."""


@dataclass(frozen=True)
class AttributionCookies:
    click_id: Optional[str]
    first_click_id: Optional[str]
    coupon_code: Optional[str]


def normalize_coupon_code(raw: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_-]", "", (raw or "").strip()).upper()
    return cleaned[:48]


def read_attribution_cookies(
    cookie_header_or_map: Union[str, Mapping[str, str], None],
    click_cookie_name: str = "_of_clk",
    coupon_cookie_name: str = "_of_cpn",
) -> AttributionCookies:
    """Extracts ``_of_clk``, ``_of_fclk``, and ``_of_cpn`` from a Cookie header or dict (FastAPI/Django/Flask)."""
    jar: Dict[str, str] = {}
    if isinstance(cookie_header_or_map, str) and cookie_header_or_map:
        for part in cookie_header_or_map.split(";"):
            eq_idx = part.find("=")
            if eq_idx <= 0:
                continue
            key = part[:eq_idx].strip()
            raw_val = part[eq_idx + 1 :].strip()
            if len(raw_val) >= 2 and raw_val[0] == '"' and raw_val[-1] == '"':
                raw_val = raw_val[1:-1]
            if key:
                jar[key] = urllib.parse.unquote(raw_val)
    elif isinstance(cookie_header_or_map, Mapping):
        for k, v in cookie_header_or_map.items():
            if v is not None:
                jar[str(k)] = urllib.parse.unquote(str(v))

    click_id = jar.get(click_cookie_name) or jar.get(f"{click_cookie_name}_js")
    first_click_id = jar.get("_of_fclk")
    raw_coupon = jar.get(coupon_cookie_name)
    coupon_code = normalize_coupon_code(raw_coupon) if raw_coupon else None
    return AttributionCookies(click_id=click_id, first_click_id=first_click_id, coupon_code=coupon_code or None)


def verify_webhook_signature(
    raw_body: Union[bytes, str],
    signature_header: Optional[str],
    webhook_secret: str,
    tolerance_seconds: int = 300,
    now_unix: Optional[int] = None,
) -> bool:
    """Verifies ``OpenFiliate-Signature: t=<sec>,v1=<hex>`` against raw unparsed request bytes.

    Supports dual-secret zero-downtime rotation (multiple ``v1=`` entries) and constant-time comparison.
    """
    if not signature_header or not webhook_secret:
        return False
    body_bytes = raw_body if isinstance(raw_body, bytes) else raw_body.encode("utf-8")
    parts = [p.strip() for p in signature_header.split(",") if p.strip()]
    t_val: Optional[int] = None
    v1_sigs = []
    for part in parts:
        if part.startswith("t="):
            try:
                t_val = int(part[2:])
            except ValueError:
                return False
        elif part.startswith("v1=") and len(part) > 3:
            v1_sigs.append(part[3:].lower())

    if t_val is None or not v1_sigs:
        return False

    current_ts = int(time.time()) if now_unix is None else int(now_unix)
    if tolerance_seconds > 0 and abs(current_ts - t_val) > tolerance_seconds:
        return False

    signed_payload = f"{t_val}.".encode("utf-8") + body_bytes
    expected_hex = hmac.new(webhook_secret.encode("utf-8"), signed_payload, hashlib.sha256).hexdigest().lower()
    return any(hmac.compare_digest(expected_hex, cand) for cand in v1_sigs)


def verify_and_parse_webhook(
    raw_body: Union[bytes, str],
    signature_header: Optional[str],
    webhook_secret: str,
    tolerance_seconds: int = 300,
    now_unix: Optional[int] = None,
) -> Dict[str, Any]:
    if not verify_webhook_signature(raw_body, signature_header, webhook_secret, tolerance_seconds, now_unix):
        raise OpenFiliateSignatureError(
            "Invalid OpenFiliate-Signature header (ensure raw unparsed request bytes were passed before JSON parsing)"
        )
    text = raw_body.decode("utf-8") if isinstance(raw_body, bytes) else raw_body
    return json.loads(text)


class _CustomersResource:
    def __init__(self, client: "OpenFiliateClient") -> None:
        self._c = client

    def upsert(
        self,
        *,
        program_id: str,
        external_id: str,
        email: Optional[str] = None,
        click_id: Optional[str] = None,
        coupon_code: Optional[str] = None,
        stripe_customer_id: Optional[str] = None,
        subscription_status: str = "lead",
    ) -> Dict[str, Any]:
        payload: Dict[str, Any] = {
            "programId": program_id,
            "externalId": external_id,
            "subscriptionStatus": subscription_status,
        }
        if email:
            payload["email"] = email
        if click_id:
            payload["clickId"] = click_id
        if coupon_code:
            payload["couponCode"] = normalize_coupon_code(coupon_code)
        if stripe_customer_id:
            payload["stripeCustomerId"] = stripe_customer_id
        return self._c._request("POST", "/v1/customers", payload)


class _ConversionsResource:
    def __init__(self, client: "OpenFiliateClient") -> None:
        self._c = client

    def create(
        self,
        *,
        program_id: str,
        idempotency_key: str,
        external_order_id: str,
        customer_external_id: str,
        amount_minor: int,
        currency: str = "USD",
        tax_amount_minor: int = 0,
        store_fee_amount_minor: int = 0,
        channel: str = "web",
        event_kind: str = "initial",
        click_id: Optional[str] = None,
        coupon_code: Optional[str] = None,
        buyer_email: Optional[str] = None,
    ) -> Dict[str, Any]:
        payload: Dict[str, Any] = {
            "programId": program_id,
            "idempotencyKey": idempotency_key,
            "externalOrderId": external_order_id,
            "customerExternalId": customer_external_id,
            "amountMinor": int(amount_minor),
            "taxAmountMinor": int(tax_amount_minor),
            "storeFeeAmountMinor": int(store_fee_amount_minor),
            "currency": currency.upper(),
            "channel": channel,
            "eventKind": event_kind,
        }
        if click_id:
            payload["clickId"] = click_id
        if coupon_code:
            payload["couponCode"] = normalize_coupon_code(coupon_code)
        if buyer_email:
            payload["buyerEmail"] = buyer_email
        return self._c._request("POST", "/v1/conversions", payload, idempotency_key=idempotency_key)

    def refund(
        self,
        conversion_id: str,
        *,
        refund_amount_minor: int,
        idempotency_key: Optional[str] = None,
        currency: Optional[str] = None,
        full_refund: bool = False,
        reason: Optional[str] = None,
        external_refund_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Reverses commission on a conversion.

        ``reason`` is required (3-500 characters): it is stored in the ledger and shown to the
        partner. Pass your payment provider's refund id as ``external_refund_id`` (or an
        ``idempotency_key``) so a retried partial refund is applied once, not twice.
        """
        clean_reason = (reason or "").strip()
        if not 3 <= len(clean_reason) <= 500:
            raise ValueError("reason is required: say why in 3-500 characters (the partner sees it on their adjustment notice)")
        payload: Dict[str, Any] = {
            "refundAmountMinor": int(refund_amount_minor),
            "fullRefund": bool(full_refund),
            "reason": clean_reason,
        }
        if currency:
            payload["currency"] = currency.upper()
        if external_refund_id:
            payload["externalRefundId"] = external_refund_id
            if not idempotency_key:
                idempotency_key = external_refund_id
        if idempotency_key:
            payload["idempotencyKey"] = idempotency_key
        safe_id = urllib.parse.quote(conversion_id, safe="")
        return self._c._request("POST", f"/v1/conversions/{safe_id}/refund", payload, idempotency_key=idempotency_key)


class _CouponsResource:
    def __init__(self, client: "OpenFiliateClient") -> None:
        self._c = client

    def create(
        self,
        *,
        program_id: str,
        affiliate_id: str,
        code: str,
        buyer_discount_label: Optional[str] = None,
        max_redemptions: Optional[int] = None,
        mobile_offering_key: Optional[str] = None,
        apple_offer_identifier: Optional[str] = None,
        google_play_offer_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Without ``buyer_discount_label`` customers see the program's own discount text."""
        payload: Dict[str, Any] = {
            "programId": program_id,
            "affiliateId": affiliate_id,
            "code": normalize_coupon_code(code),
        }
        if buyer_discount_label:
            payload["buyerDiscountLabel"] = buyer_discount_label
        if max_redemptions is not None:
            payload["maxRedemptions"] = int(max_redemptions)
        if mobile_offering_key:
            payload["mobileOfferingKey"] = mobile_offering_key
        if apple_offer_identifier:
            payload["appleOfferIdentifier"] = apple_offer_identifier
        if google_play_offer_id:
            payload["googlePlayOfferId"] = google_play_offer_id
        return self._c._request("POST", "/v1/coupons", payload)

    def validate(self, code: str, *, program_id: Optional[str] = None) -> Dict[str, Any]:
        payload: Dict[str, Any] = {"code": normalize_coupon_code(code)}
        if program_id:
            payload["programId"] = program_id
        return self._c._request("POST", "/v1/sdk/coupons/validate", payload)


class _WebhooksResource:
    @staticmethod
    def verify_and_parse(
        raw_body: Union[bytes, str],
        signature_header: Optional[str],
        webhook_secret: str,
        tolerance_seconds: int = 300,
    ) -> Dict[str, Any]:
        return verify_and_parse_webhook(raw_body, signature_header, webhook_secret, tolerance_seconds)


_LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Never follow a redirect: it would re-send the secret key to wherever the redirect points."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # type: ignore[override]
        raise OpenFiliateError(
            f"OpenFiliate API answered with a redirect ({code}) to {newurl}; refusing to follow it. "
            "Check base_url (use the exact https:// API address)."
        )


_OPENER = urllib.request.build_opener(_NoRedirect())


class OpenFiliateClient:
    """Thread-safe OpenFiliate Server SDK client for FastAPI, Django, Flask, and Celery workers."""

    def __init__(
        self,
        secret_key: str,
        *,
        base_url: str = "https://app.openfiliate.com",
        timeout_seconds: float = 10.0,
        max_retries: int = 2,
    ) -> None:
        if not secret_key:
            raise ValueError("secret_key ('of_sk_...') is required")
        parsed_base = urllib.parse.urlsplit(base_url)
        host = (parsed_base.hostname or "").lower()
        is_loopback = host in _LOOPBACK_HOSTS or host.endswith(".localhost")
        if parsed_base.scheme != "https" and not (parsed_base.scheme == "http" and is_loopback):
            raise ValueError("base_url must use https:// (plain http:// is only allowed for localhost)")
        self._secret_key = secret_key
        self._base_url = base_url.rstrip("/")
        self._timeout = timeout_seconds
        self._max_retries = max(0, int(max_retries))
        self.customers = _CustomersResource(self)
        self.conversions = _ConversionsResource(self)
        self.coupons = _CouponsResource(self)
        self.webhooks = _WebhooksResource()

    def _request(
        self,
        method: str,
        path: str,
        body: Optional[Dict[str, Any]] = None,
        *,
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        url = f"{self._base_url}{path}"
        headers = {
            "Authorization": f"Bearer {self._secret_key}",
            "Content-Type": "application/json",
            "User-Agent": "openfiliate-python/1.1.2",
        }
        if idempotency_key:
            if "\r" in idempotency_key or "\n" in idempotency_key:
                raise ValueError("idempotency_key must not contain CR/LF characters")
            headers["Idempotency-Key"] = idempotency_key
        encoded = json.dumps(body).encode("utf-8") if body is not None else None

        attempt = 0
        while True:
            req = urllib.request.Request(url, data=encoded, headers=headers, method=method)
            try:
                with _OPENER.open(req, timeout=self._timeout) as resp:
                    raw = resp.read().decode("utf-8")
                    return json.loads(raw) if raw else {}
            except urllib.error.HTTPError as exc:
                try:
                    err_body = exc.read().decode("utf-8", errors="replace")
                except (OSError, http.client.HTTPException):
                    err_body = ""  # The connection dropped while the error was being read: its status still counts.
                if exc.code >= 500 and attempt < self._max_retries and (method == "GET" or idempotency_key):
                    attempt += 1
                    time.sleep(0.15 * (2 ** (attempt - 1)))
                    continue
                raise OpenFiliateApiError(exc.code, method, path, err_body, exc.headers.get("X-Request-Id") if exc.headers else None) from exc
            except (OSError, http.client.HTTPException) as exc:
                if attempt < self._max_retries and (method == "GET" or idempotency_key):
                    attempt += 1
                    time.sleep(0.15 * (2 ** (attempt - 1)))
                    continue
                raise OpenFiliateError(f"Network error calling {method} {path}: {exc}") from exc


__all__ = [
    "AttributionCookies",
    "OpenFiliateApiError",
    "OpenFiliateClient",
    "OpenFiliateError",
    "OpenFiliateSignatureError",
    "normalize_coupon_code",
    "read_attribution_cookies",
    "verify_and_parse_webhook",
    "verify_webhook_signature",
]
