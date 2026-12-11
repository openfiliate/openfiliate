# frozen_string_literal: true

require "erb"
require "json"
require "net/http"
require "openssl"
require "uri"

# Official thread-safe Ruby 3.0+ Server SDK for OpenFiliate (Rails, Sinatra, Sidekiq).
module OpenFiliate
  class Error < StandardError; end
  class SignatureError < Error; end

  # An error answer from the OpenFiliate API. Same message as before (it is still an
  # OpenFiliate::Error), plus the API's code, message, request id and doc link.
  class ApiError < Error
    attr_reader :status, :code, :api_message, :request_id, :doc_url, :body

    def initialize(message, status:, body:, request_id: nil)
      super(message)
      @status = status
      @body = body
      @code = "http_#{status}"
      @api_message = body.to_s
      @request_id = request_id
      @doc_url = nil
      err = begin
        parsed = JSON.parse(body.to_s)
        parsed.is_a?(Hash) ? parsed["error"] : nil
      rescue JSON::ParserError
        nil
      end
      return unless err.is_a?(Hash)

      @code = err["code"] if err["code"].is_a?(String)
      @api_message = err["message"] if err["message"].is_a?(String)
      @request_id = err["request_id"] if err["request_id"].is_a?(String)
      @doc_url = err["doc_url"] if err["doc_url"].is_a?(String)
    end
  end

  module Webhook
    module_function

    def verify_and_parse(raw_body, signature_header, webhook_secret, tolerance_seconds: 300)
      raise SignatureError, "Missing OpenFiliate-Signature header or secret" if signature_header.to_s.empty? || webhook_secret.to_s.empty?

      timestamp = nil
      v1_sigs = []
      signature_header.split(",").each do |part|
        trimmed = part.strip
        if trimmed.start_with?("t=")
          timestamp = Integer(trimmed[2..], exception: false)
        elsif trimmed.start_with?("v1=") && trimmed.length > 3
          v1_sigs << trimmed[3..].downcase
        end
      end

      raise SignatureError, "Malformed OpenFiliate-Signature header" if timestamp.nil? || v1_sigs.empty?
      if tolerance_seconds.positive? && (Time.now.to_i - timestamp).abs > tolerance_seconds
        raise SignatureError, "Webhook timestamp outside replay tolerance window"
      end

      expected = OpenSSL::HMAC.hexdigest("SHA256", webhook_secret, "#{timestamp}.#{raw_body}").downcase
      matched = v1_sigs.any? do |cand|
        cand.bytesize == expected.bytesize && OpenSSL.fixed_length_secure_compare(expected, cand)
      end
      raise SignatureError, "Invalid OpenFiliate-Signature HMAC digest" unless matched

      JSON.parse(raw_body)
    end
  end

  class Client
    def initialize(secret_key:, base_url: "https://app.openfiliate.com", timeout: 10)
      raise ArgumentError, "secret_key ('of_sk_...') is required" if secret_key.to_s.empty?

      @secret_key = secret_key
      @base_url = base_url.sub(%r{/\z}, "")
      @timeout = timeout
    end

    def self.read_attribution_cookies(cookies_hash)
      raw_cpn = cookies_hash["_of_cpn"] || cookies_hash[:_of_cpn]
      {
        click_id: cookies_hash["_of_clk"] || cookies_hash["_of_clk_js"] || cookies_hash[:_of_clk],
        first_click_id: cookies_hash["_of_fclk"] || cookies_hash[:_of_fclk],
        coupon_code: raw_cpn ? raw_cpn.to_s.gsub(/[^A-Za-z0-9_-]/, "").upcase : nil
      }
    end

    def upsert_customer(program_id:, external_id:, email: nil, click_id: nil, coupon_code: nil, subscription_status: "lead")
      post("/v1/customers", {
        programId: program_id,
        externalId: external_id,
        email: email,
        clickId: click_id,
        couponCode: coupon_code,
        subscriptionStatus: subscription_status
      }.compact)
    end

    def record_conversion(program_id:, idempotency_key:, external_order_id:, customer_external_id:, amount_minor:, currency: "USD", tax_amount_minor: 0, store_fee_amount_minor: 0, channel: "web", click_id: nil, coupon_code: nil)
      post(
        "/v1/conversions",
        {
          programId: program_id,
          idempotencyKey: idempotency_key,
          externalOrderId: external_order_id,
          customerExternalId: customer_external_id,
          amountMinor: Integer(amount_minor),
          taxAmountMinor: Integer(tax_amount_minor),
          storeFeeAmountMinor: Integer(store_fee_amount_minor),
          currency: currency.upcase,
          channel: channel,
          clickId: click_id,
          couponCode: coupon_code
        }.compact,
        idempotency_key: idempotency_key
      )
    end

    # reason: required, 3-500 characters (stored in the ledger and shown to the partner).
    # external_refund_id: your payment provider's refund id; it becomes the Idempotency-Key when
    # none is given, so a retried partial refund is applied once, not twice.
    def refund_conversion(conversion_id, refund_amount_minor:, idempotency_key: nil, full_refund: false, reason: nil, external_refund_id: nil)
      clean_reason = reason.to_s.strip
      unless clean_reason.length.between?(3, 500)
        raise ArgumentError, "reason is required: say why in 3-500 characters (the partner sees it on their adjustment notice)"
      end

      idempotency_key ||= external_refund_id
      escaped = ERB::Util.url_encode(conversion_id.to_s)
      post(
        "/v1/conversions/#{escaped}/refund",
        {
          refundAmountMinor: Integer(refund_amount_minor),
          fullRefund: full_refund,
          reason: clean_reason,
          externalRefundId: external_refund_id,
          idempotencyKey: idempotency_key
        }.compact,
        idempotency_key: idempotency_key
      )
    end

    private

    def post(path, payload, idempotency_key: nil)
      uri = URI.parse("#{@base_url}#{path}")
      http = Net::HTTP.new(uri.host, uri.port)
      http.use_ssl = uri.scheme == "https"
      http.open_timeout = @timeout
      http.read_timeout = @timeout

      req = Net::HTTP::Post.new(uri.request_uri)
      req["Authorization"] = "Bearer #{@secret_key}"
      req["Content-Type"] = "application/json"
      req["User-Agent"] = "openfiliate-ruby/1.1.1"
      req["Idempotency-Key"] = idempotency_key if idempotency_key
      req.body = JSON.generate(payload)

      res = http.request(req)
      code = res.code.to_i
      unless code.between?(200, 299)
        raise ApiError.new("OpenFiliate API POST #{path} failed (#{code}): #{res.body}", status: code, body: res.body, request_id: res["X-Request-Id"])
      end

      res.body.to_s.empty? ? {} : JSON.parse(res.body)
    end
  end
end
