# frozen_string_literal: true

require_relative "../lib/openfiliate"

raw = '{"id":"evt_rb_1","type":"conversion.created"}'
ts = Time.now.to_i
secret = "whsec_ruby_secret"
sig = OpenSSL::HMAC.hexdigest("SHA256", secret, "#{ts}.#{raw}")
parsed = OpenFiliate::Webhook.verify_and_parse(raw, "t=#{ts},v1=#{sig}", secret)
raise "Expected evt_rb_1" unless parsed["id"] == "evt_rb_1"

cookies = OpenFiliate::Client.read_attribution_cookies({ "_of_clk" => "clk_rb99", "_of_cpn" => "maya20" })
raise "Expected MAYA20" unless cookies[:coupon_code] == "MAYA20" && cookies[:click_id] == "clk_rb99"

puts "Ruby SDK verification OK"

begin
  OpenFiliate::Client.new(secret_key: "of_sk_test_rb", base_url: "http://127.0.0.1:9").refund_conversion("cnv_1", refund_amount_minor: 100)
  raise "Expected refund without a reason to be refused before any request"
rescue ArgumentError => e
  raise "Unexpected message: #{e.message}" unless e.message.include?("reason is required")
end

api_err = OpenFiliate::ApiError.new(
  "OpenFiliate API POST /v1/x failed (400): body",
  status: 400,
  body: '{"error":{"code":"validation_failed","message":"Bad input","request_id":"req_1","doc_url":"https://d"}}'
)
raise "ApiError must stay an OpenFiliate::Error" unless api_err.is_a?(OpenFiliate::Error)
raise "ApiError fields" unless api_err.code == "validation_failed" && api_err.request_id == "req_1" && api_err.doc_url == "https://d" && api_err.status == 400

puts "Ruby SDK refund/error checks OK"
