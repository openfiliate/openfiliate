// Package openfiliate provides a thread-safe, zero-dependency Go Server SDK for OpenFiliate.
// It supports first-party Safari ITP cookie extraction, deterministic Idempotency-Key conversion
// recording, and raw-bytes constant-time OpenFiliate-Signature HMAC-SHA256 webhook verification.
package openfiliate

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// ErrInvalidWebhookSignature is returned when OpenFiliate-Signature verification fails.
var ErrInvalidWebhookSignature = errors.New("openfiliate: invalid or expired OpenFiliate-Signature header")

type AttributionCookies struct {
	ClickID      string
	FirstClickID string
	CouponCode   string
}

type ConversionInput struct {
	ProgramID           string `json:"programId"`
	IdempotencyKey      string `json:"idempotencyKey"`
	ExternalOrderID     string `json:"externalOrderId"`
	CustomerExternalID  string `json:"customerExternalId"`
	AmountMinor         int64  `json:"amountMinor"`
	TaxAmountMinor      int64  `json:"taxAmountMinor,omitempty"`
	StoreFeeAmountMinor int64  `json:"storeFeeAmountMinor,omitempty"`
	Currency            string `json:"currency"`
	Channel             string `json:"channel,omitempty"`
	EventKind           string `json:"eventKind,omitempty"`
	ClickID             string `json:"clickId,omitempty"`
	CouponCode          string `json:"couponCode,omitempty"`
	BuyerEmail          string `json:"buyerEmail,omitempty"`
}

type LeadUpsertInput struct {
	ProgramID          string `json:"programId"`
	ExternalID         string `json:"externalId"`
	Email              string `json:"email,omitempty"`
	ClickID            string `json:"clickId,omitempty"`
	CouponCode         string `json:"couponCode,omitempty"`
	StripeCustomerID   string `json:"stripeCustomerId,omitempty"`
	SubscriptionStatus string `json:"subscriptionStatus,omitempty"`
}

// RefundInput reverses commission on a conversion. Reason is required (3-500 characters): it is
// stored in the ledger and shown to the partner. Set ExternalRefundID to your payment provider's
// refund id (or set IdempotencyKey) so a retried partial refund is applied once, not twice.
type RefundInput struct {
	RefundAmountMinor int64  `json:"refundAmountMinor"`
	Currency          string `json:"currency,omitempty"`
	FullRefund        bool   `json:"fullRefund,omitempty"`
	Reason            string `json:"reason,omitempty"`
	IdempotencyKey    string `json:"idempotencyKey,omitempty"`
	ExternalRefundID  string `json:"externalRefundId,omitempty"`
}

// ErrRefundReasonRequired is returned by RefundConversion, before any request, when Reason is
// missing or not 3-500 characters.
var ErrRefundReasonRequired = errors.New("openfiliate: refund reason is required: say why in 3-500 characters (the partner sees it on their adjustment notice)")

// APIError is an error answer from the OpenFiliate API. Its Error() text is unchanged from
// earlier versions; use errors.As to read the API's code, message, request id and doc link.
type APIError struct {
	Method    string
	Path      string
	Status    int
	Code      string
	Message   string
	RequestID string
	DocURL    string
	Body      string
}

func (e *APIError) Error() string {
	return fmt.Sprintf("openfiliate: %s %s failed (%d): %s", e.Method, e.Path, e.Status, e.Body)
}

func newAPIError(method, path string, resp *http.Response, body []byte) *APIError {
	e := &APIError{
		Method:    method,
		Path:      path,
		Status:    resp.StatusCode,
		Code:      "http_" + strconv.Itoa(resp.StatusCode),
		Message:   string(body),
		RequestID: resp.Header.Get("X-Request-Id"),
		Body:      string(body),
	}
	var parsed struct {
		Error *struct {
			Code      string `json:"code"`
			Message   string `json:"message"`
			RequestID string `json:"request_id"`
			DocURL    string `json:"doc_url"`
		} `json:"error"`
	}
	if json.Unmarshal(body, &parsed) == nil && parsed.Error != nil {
		if parsed.Error.Code != "" {
			e.Code = parsed.Error.Code
		}
		if parsed.Error.Message != "" {
			e.Message = parsed.Error.Message
		}
		if parsed.Error.RequestID != "" {
			e.RequestID = parsed.Error.RequestID
		}
		e.DocURL = parsed.Error.DocURL
	}
	return e
}

type Client struct {
	secretKey  string
	baseURL    string
	httpClient *http.Client
}

type Option func(*Client)

func WithBaseURL(baseURL string) Option {
	return func(c *Client) { c.baseURL = strings.TrimRight(baseURL, "/") }
}

func WithHTTPClient(hc *http.Client) Option {
	return func(c *Client) {
		if hc != nil {
			c.httpClient = hc
		}
	}
}

func NewClient(secretKey string, opts ...Option) *Client {
	c := &Client{
		secretKey:  secretKey,
		baseURL:    "https://app.openfiliate.com",
		httpClient: &http.Client{Timeout: 10 * time.Second},
	}
	for _, opt := range opts {
		opt(c)
	}
	return c
}

func ReadAttributionCookies(r *http.Request) AttributionCookies {
	var out AttributionCookies
	if c, err := r.Cookie("_of_clk"); err == nil && c.Value != "" {
		out.ClickID, _ = url.QueryUnescape(c.Value)
	} else if cjs, err := r.Cookie("_of_clk_js"); err == nil && cjs.Value != "" {
		out.ClickID, _ = url.QueryUnescape(cjs.Value)
	}
	if fc, err := r.Cookie("_of_fclk"); err == nil {
		out.FirstClickID, _ = url.QueryUnescape(fc.Value)
	}
	if cp, err := r.Cookie("_of_cpn"); err == nil {
		raw, _ := url.QueryUnescape(cp.Value)
		out.CouponCode = strings.ToUpper(strings.TrimSpace(raw))
	}
	return out
}

func VerifyWebhookSignature(rawBody []byte, sigHeader string, webhookSecret string, tolerance time.Duration) bool {
	if sigHeader == "" || webhookSecret == "" {
		return false
	}
	var ts int64 = -1
	var v1Sigs [][]byte
	for _, part := range strings.Split(sigHeader, ",") {
		p := strings.TrimSpace(part)
		if strings.HasPrefix(p, "t=") {
			parsed, err := strconv.ParseInt(p[2:], 10, 64)
			if err != nil {
				return false
			}
			ts = parsed
		} else if strings.HasPrefix(p, "v1=") && len(p) > 3 {
			decoded, err := hex.DecodeString(p[3:])
			if err == nil {
				v1Sigs = append(v1Sigs, decoded)
			}
		}
	}
	if ts < 0 || len(v1Sigs) == 0 {
		return false
	}
	if tolerance > 0 && math.Abs(float64(time.Now().Unix()-ts)) > tolerance.Seconds() {
		return false
	}
	mac := hmac.New(sha256.New, []byte(webhookSecret))
	mac.Write([]byte(strconv.FormatInt(ts, 10) + "."))
	mac.Write(rawBody)
	expected := mac.Sum(nil)
	for _, cand := range v1Sigs {
		if hmac.Equal(expected, cand) {
			return true
		}
	}
	return false
}

func VerifyAndParseWebhook(rawBody []byte, sigHeader string, webhookSecret string, out any) error {
	if !VerifyWebhookSignature(rawBody, sigHeader, webhookSecret, 5*time.Minute) {
		return ErrInvalidWebhookSignature
	}
	return json.Unmarshal(rawBody, out)
}

func (c *Client) UpsertCustomer(ctx context.Context, in LeadUpsertInput, out any) error {
	return c.doJSON(ctx, http.MethodPost, "/v1/customers", in, "", out)
}

func (c *Client) RecordConversion(ctx context.Context, in ConversionInput, out any) error {
	if in.Currency == "" {
		in.Currency = "USD"
	}
	return c.doJSON(ctx, http.MethodPost, "/v1/conversions", in, in.IdempotencyKey, out)
}

func (c *Client) RefundConversion(ctx context.Context, conversionID string, in RefundInput, out any) error {
	in.Reason = strings.TrimSpace(in.Reason)
	if n := len([]rune(in.Reason)); n < 3 || n > 500 {
		return ErrRefundReasonRequired
	}
	if in.IdempotencyKey == "" && in.ExternalRefundID != "" {
		in.IdempotencyKey = in.ExternalRefundID
	}
	path := "/v1/conversions/" + url.PathEscape(conversionID) + "/refund"
	return c.doJSON(ctx, http.MethodPost, path, in, in.IdempotencyKey, out)
}

func (c *Client) doJSON(ctx context.Context, method, path string, body any, idemKey string, out any) error {
	var reader io.Reader
	if body != nil {
		buf, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(buf)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, reader)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.secretKey)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "openfiliate-go/1.1.1")
	if idemKey != "" {
		req.Header.Set("Idempotency-Key", idemKey)
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	respBytes, err := io.ReadAll(resp.Body)
	if err != nil {
		return err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return newAPIError(method, path, resp, respBytes)
	}
	if out != nil && len(respBytes) > 0 {
		return json.Unmarshal(respBytes, out)
	}
	return nil
}
