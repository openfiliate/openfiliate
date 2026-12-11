//! Official Rust Server SDK for OpenFiliate (Axum, Actix-Web, Tokio).

use hmac::{Hmac, Mac};
use serde::Serialize;
use serde_json::Value;
use sha2::Sha256;
use std::fmt;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

type HmacSha256 = Hmac<Sha256>;

#[derive(Clone)]
pub struct OpenFiliateClient {
    secret_key: String,
    base_url: String,
    http: reqwest::Client,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversionRequest<'a> {
    pub program_id: &'a str,
    pub idempotency_key: &'a str,
    pub external_order_id: &'a str,
    pub customer_external_id: &'a str,
    pub amount_minor: i64,
    pub currency: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub click_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub coupon_code: Option<&'a str>,
}

/// An error answer from the OpenFiliate API (`{ "error": { "code", "message", "request_id", "doc_url" } }`).
#[derive(Debug, Clone)]
pub struct ApiError {
    pub status: u16,
    pub code: String,
    pub message: String,
    pub request_id: Option<String>,
    pub doc_url: Option<String>,
}

impl fmt::Display for ApiError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "OpenFiliate API error ({}): {}: {}", self.status, self.code, self.message)?;
        if let Some(id) = &self.request_id {
            write!(f, " (request id {id})")?;
        }
        Ok(())
    }
}

impl std::error::Error for ApiError {}

/// What a `try_*` call can fail with: the API said no ([`ApiError`]), or the request itself failed.
#[derive(Debug)]
pub enum OpenFiliateError {
    Api(ApiError),
    Http(reqwest::Error),
}

impl fmt::Display for OpenFiliateError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            OpenFiliateError::Api(e) => fmt::Display::fmt(e, f),
            OpenFiliateError::Http(e) => fmt::Display::fmt(e, f),
        }
    }
}

impl std::error::Error for OpenFiliateError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            OpenFiliateError::Api(e) => Some(e),
            OpenFiliateError::Http(e) => Some(e),
        }
    }
}

impl From<reqwest::Error> for OpenFiliateError {
    fn from(e: reqwest::Error) -> Self {
        OpenFiliateError::Http(e)
    }
}

/// Default request timeout.
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(10);

impl OpenFiliateClient {
    /// A client with the default 10 second request timeout.
    pub fn new(secret_key: impl Into<String>, base_url: Option<&str>) -> Self {
        Self::with_timeout(secret_key, base_url, DEFAULT_TIMEOUT)
    }

    /// A client whose requests give up after `timeout`.
    pub fn with_timeout(secret_key: impl Into<String>, base_url: Option<&str>, timeout: Duration) -> Self {
        let http = reqwest::Client::builder()
            .timeout(timeout)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            secret_key: secret_key.into(),
            base_url: base_url.unwrap_or("https://app.openfiliate.com").trim_end_matches('/').to_string(),
            http,
        }
    }

    pub async fn record_conversion(&self, input: &ConversionRequest<'_>) -> Result<Value, reqwest::Error> {
        self.http
            .post(format!("{}/v1/conversions", self.base_url))
            .bearer_auth(&self.secret_key)
            .header("Idempotency-Key", input.idempotency_key)
            .json(input)
            .send()
            .await?
            .error_for_status()?
            .json::<Value>()
            .await
    }

    /// Like [`record_conversion`](Self::record_conversion), but an error answer comes back as
    /// [`OpenFiliateError::Api`] with the API's code, message, request id and doc link.
    pub async fn try_record_conversion(&self, input: &ConversionRequest<'_>) -> Result<Value, OpenFiliateError> {
        let resp = self
            .http
            .post(format!("{}/v1/conversions", self.base_url))
            .bearer_auth(&self.secret_key)
            .header("Idempotency-Key", input.idempotency_key)
            .json(input)
            .send()
            .await?;
        let status = resp.status();
        let header_request_id = resp
            .headers()
            .get("X-Request-Id")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let text = resp.text().await?;
        let body: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
        if status.is_success() {
            return Ok(if body.is_null() { Value::Object(Default::default()) } else { body });
        }
        let err = body.get("error");
        let field = |k: &str| err.and_then(|e| e.get(k)).and_then(Value::as_str).map(str::to_string);
        Err(OpenFiliateError::Api(ApiError {
            status: status.as_u16(),
            code: field("code").unwrap_or_else(|| format!("http_{}", status.as_u16())),
            message: field("message").unwrap_or_else(|| text.chars().take(300).collect()),
            request_id: field("request_id").or(header_request_id),
            doc_url: field("doc_url"),
        }))
    }
}

/// Verifies `OpenFiliate-Signature: t=<sec>,v1=<hex>` against raw unparsed request bytes in constant time.
/// Returns false when the secret or the header is empty (an unset secret must never verify).
pub fn verify_webhook_signature(raw_body: &[u8], sig_header: &str, webhook_secret: &str, tolerance_secs: u64) -> bool {
    if webhook_secret.is_empty() || sig_header.trim().is_empty() {
        return false;
    }
    let mut ts_opt: Option<u64> = None;
    let mut v1_sigs: Vec<Vec<u8>> = Vec::new();
    for part in sig_header.split(',') {
        let p = part.trim();
        if let Some(rest) = p.strip_prefix("t=") {
            if let Ok(parsed) = rest.parse::<u64>() {
                ts_opt = Some(parsed);
            } else {
                return false;
            }
        } else if let Some(rest) = p.strip_prefix("v1=") {
            if let Ok(bytes) = hex::decode(rest) {
                v1_sigs.push(bytes);
            }
        }
    }
    let Some(ts) = ts_opt else { return false };
    if v1_sigs.is_empty() {
        return false;
    }
    if tolerance_secs > 0 {
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        if now.abs_diff(ts) > tolerance_secs {
            return false;
        }
    }
    let Ok(mut mac) = HmacSha256::new_from_slice(webhook_secret.as_bytes()) else {
        return false;
    };
    mac.update(format!("{ts}.").as_bytes());
    mac.update(raw_body);
    v1_sigs.iter().any(|cand| mac.clone().verify_slice(cand).is_ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sign(secret: &str, ts: u64, body: &[u8]) -> String {
        let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).unwrap();
        mac.update(format!("{ts}.").as_bytes());
        mac.update(body);
        format!("t={ts},v1={}", hex::encode(mac.finalize().into_bytes()))
    }

    #[test]
    fn verifies_a_good_signature() {
        let header = sign("whsec_test", 1_700_000_000, b"{}");
        assert!(verify_webhook_signature(b"{}", &header, "whsec_test", 0));
    }

    #[test]
    fn empty_secret_or_header_never_verifies() {
        // An HMAC keyed with "" is computable by anyone, so an unset secret must not verify.
        let header = sign("", 1_700_000_000, b"{}");
        assert!(!verify_webhook_signature(b"{}", &header, "", 0));
        assert!(!verify_webhook_signature(b"{}", "", "whsec_test", 0));
        assert!(!verify_webhook_signature(b"{}", "   ", "whsec_test", 0));
    }
}
