import hashlib
import hmac
import json
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
import sys
import pathlib

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "src"))

from openfiliate import (
    OpenFiliateApiError,
    OpenFiliateClient,
    OpenFiliateError,
    OpenFiliateSignatureError,
    read_attribution_cookies,
    verify_and_parse_webhook,
)


class _MockHandler(BaseHTTPRequestHandler):
    last_headers = {}
    last_body = {}

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length).decode("utf-8")
        _MockHandler.last_headers = dict(self.headers)
        _MockHandler.last_body = json.loads(raw) if raw else {}
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps({"ok": True, "conversionId": "cnv_py_1"}).encode("utf-8"))

    def log_message(self, fmt, *args):
        return


class OpenFiliatePythonSdkTests(unittest.TestCase):
    def test_webhook_hmac_and_dual_secret_rotation(self):
        raw = b'{"id":"evt_py_1","type":"conversion.created","amountMinor":4900}'
        ts = int(time.time())
        secret_new = "whsec_new_secret"
        secret_old = "whsec_old_secret"
        sig_old = hmac.new(secret_old.encode(), f"{ts}.".encode() + raw, hashlib.sha256).hexdigest()
        sig_new = hmac.new(secret_new.encode(), f"{ts}.".encode() + raw, hashlib.sha256).hexdigest()
        header = f"t={ts},v1={sig_old},v1={sig_new}"

        parsed = verify_and_parse_webhook(raw, header, secret_new)
        self.assertEqual(parsed["id"], "evt_py_1")

        with self.assertRaises(OpenFiliateSignatureError):
            verify_and_parse_webhook(raw, f"t={ts - 900},v1={sig_new}", secret_new, tolerance_seconds=300)

    def test_cookie_extraction_and_idempotent_conversion_post(self):
        cookies = read_attribution_cookies("_of_clk=clk_abc123; _of_cpn=maya20")
        self.assertEqual(cookies.click_id, "clk_abc123")
        self.assertEqual(cookies.coupon_code, "MAYA20")

        server = HTTPServer(("127.0.0.1", 0), _MockHandler)
        port = server.server_address[1]
        thread = threading.Thread(target=server.handle_request, daemon=True)
        thread.start()
        try:
            client = OpenFiliateClient("of_sk_test_py", base_url=f"http://127.0.0.1:{port}")
            res = client.conversions.create(
                program_id="prg_1",
                idempotency_key="stripe_in_99",
                external_order_id="ord_99",
                customer_external_id="cus_99",
                amount_minor=4900,
                currency="USD",
                click_id=cookies.click_id,
                coupon_code=cookies.coupon_code,
            )
            self.assertTrue(res["ok"])
            self.assertEqual(_MockHandler.last_headers.get("Idempotency-Key"), "stripe_in_99")
            self.assertEqual(_MockHandler.last_body["amountMinor"], 4900)
            self.assertEqual(_MockHandler.last_body["couponCode"], "MAYA20")
        finally:
            server.server_close()


class _RedirectHandler(BaseHTTPRequestHandler):
    hits = 0

    def do_POST(self):
        self.rfile.read(int(self.headers.get("Content-Length", "0")))
        _RedirectHandler.hits += 1
        self.send_response(307)
        self.send_header("Location", "http://127.0.0.1:1/steal")
        self.end_headers()

    def log_message(self, fmt, *args):
        return


class _DroppedErrorHandler(BaseHTTPRequestHandler):
    """Sends an error's status, then closes before the promised body is complete."""

    def do_POST(self):
        self.rfile.read(int(self.headers.get("Content-Length", "0")))
        self.send_response(409)
        self.send_header("Content-Length", "500")
        self.end_headers()
        self.wfile.write(b"{")

    def log_message(self, fmt, *args):
        return


class _ErrorHandler(BaseHTTPRequestHandler):
    def do_POST(self):
        self.rfile.read(int(self.headers.get("Content-Length", "0")))
        body = json.dumps(
            {"error": {"code": "validation_failed", "message": "Bad input", "request_id": "req_abc", "doc_url": "https://docs/x"}}
        ).encode("utf-8")
        self.send_response(400)
        self.send_header("Content-Type", "application/json")
        self.send_header("X-Request-Id", "req_abc")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        return


def _serve_once(handler):
    server = HTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.handle_request, daemon=True).start()
    return server


class OpenFiliateSecurityTests(unittest.TestCase):
    def test_base_url_must_be_https_except_loopback(self):
        with self.assertRaises(ValueError):
            OpenFiliateClient("of_sk_test_py", base_url="http://api.example.com")
        OpenFiliateClient("of_sk_test_py", base_url="https://api.example.com")
        OpenFiliateClient("of_sk_test_py", base_url="http://localhost:8787")

    def test_redirects_are_not_followed(self):
        server = _serve_once(_RedirectHandler)
        try:
            client = OpenFiliateClient("of_sk_test_py", base_url=f"http://127.0.0.1:{server.server_address[1]}", max_retries=0)
            with self.assertRaises(OpenFiliateError) as ctx:
                client.customers.upsert(program_id="prg_1", external_id="cus_1")
            self.assertIn("redirect", str(ctx.exception))
            self.assertEqual(_RedirectHandler.hits, 1)
        finally:
            server.server_close()

    def test_api_error_carries_code_and_request_id(self):
        server = _serve_once(_ErrorHandler)
        try:
            client = OpenFiliateClient("of_sk_test_py", base_url=f"http://127.0.0.1:{server.server_address[1]}")
            with self.assertRaises(OpenFiliateApiError) as ctx:
                client.customers.upsert(program_id="prg_1", external_id="cus_1")
            err = ctx.exception
            self.assertEqual(err.status, 400)
            self.assertEqual(err.code, "validation_failed")
            self.assertEqual(err.api_message, "Bad input")
            self.assertEqual(err.request_id, "req_abc")
            self.assertEqual(err.doc_url, "https://docs/x")
            self.assertTrue(str(err).startswith("OpenFiliate API POST /v1/customers failed (400): "))
        finally:
            server.server_close()

    def test_error_status_survives_a_dropped_connection(self):
        server = _serve_once(_DroppedErrorHandler)
        try:
            client = OpenFiliateClient("of_sk_test_py", base_url=f"http://127.0.0.1:{server.server_address[1]}")
            with self.assertRaises(OpenFiliateApiError) as ctx:
                client.customers.upsert(program_id="prg_1", external_id="cus_1")
            self.assertEqual(ctx.exception.status, 409)
        finally:
            server.server_close()

    def test_refund_requires_reason_and_sends_refund_id_as_idempotency_key(self):
        client = OpenFiliateClient("of_sk_test_py", base_url="http://127.0.0.1:9")
        with self.assertRaises(ValueError):
            client.conversions.refund("cnv_1", refund_amount_minor=100)
        with self.assertRaises(ValueError):
            client.conversions.refund("cnv_1", refund_amount_minor=100, reason="  ")

        server = _serve_once(_MockHandler)
        try:
            client = OpenFiliateClient("of_sk_test_py", base_url=f"http://127.0.0.1:{server.server_address[1]}")
            client.conversions.refund("cnv_1", refund_amount_minor=100, reason="Customer refund", external_refund_id="re_123")
            self.assertEqual(_MockHandler.last_headers.get("Idempotency-Key"), "re_123")
            self.assertEqual(_MockHandler.last_body["reason"], "Customer refund")
            self.assertEqual(_MockHandler.last_body["externalRefundId"], "re_123")
        finally:
            server.server_close()


if __name__ == "__main__":
    unittest.main()
