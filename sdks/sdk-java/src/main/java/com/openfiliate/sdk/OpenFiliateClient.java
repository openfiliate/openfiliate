package com.openfiliate.sdk;

import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * Thread-safe Java 17+ Server SDK for OpenFiliate (Spring Boot, Micronaut, Quarkus).
 */
public final class OpenFiliateClient {
    private final String secretKey;
    private final String baseUrl;
    private final HttpClient httpClient;

    public OpenFiliateClient(String secretKey) {
        this(secretKey, "https://app.openfiliate.com");
    }

    public OpenFiliateClient(String secretKey, String baseUrl) {
        if (secretKey == null || secretKey.isBlank()) {
            throw new IllegalArgumentException("OpenFiliate secretKey ('of_sk_...') is required");
        }
        this.secretKey = secretKey;
        this.baseUrl = baseUrl.replaceAll("/+$", "");
        this.httpClient = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();
    }

    public static boolean verifyWebhookSignature(
            byte[] rawBody,
            String signatureHeader,
            String webhookSecret,
            long toleranceSeconds
    ) {
        if (rawBody == null || signatureHeader == null || webhookSecret == null || webhookSecret.isEmpty()) {
            return false;
        }
        Long ts = null;
        List<byte[]> v1Sigs = new ArrayList<>();
        for (String part : signatureHeader.split(",")) {
            String p = part.trim();
            if (p.startsWith("t=")) {
                try {
                    ts = Long.parseLong(p.substring(2));
                } catch (NumberFormatException e) {
                    return false;
                }
            } else if (p.startsWith("v1=") && p.length() > 3) {
                try {
                    v1Sigs.add(HexFormat.of().parseHex(p.substring(3)));
                } catch (IllegalArgumentException ignored) {
                }
            }
        }
        if (ts == null || v1Sigs.isEmpty()) {
            return false;
        }
        if (toleranceSeconds > 0 && Math.abs(Instant.now().getEpochSecond() - ts) > toleranceSeconds) {
            return false;
        }
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(webhookSecret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            mac.update((ts + ".").getBytes(StandardCharsets.UTF_8));
            byte[] expected = mac.doFinal(rawBody);
            for (byte[] candidate : v1Sigs) {
                if (MessageDigest.isEqual(expected, candidate)) {
                    return true;
                }
            }
            return false;
        } catch (Exception e) {
            return false;
        }
    }

    public String postJson(String path, String jsonBody, String idempotencyKey) throws Exception {
        HttpRequest.Builder builder = HttpRequest.newBuilder()
                .uri(URI.create(this.baseUrl + path))
                .timeout(Duration.ofSeconds(10))
                .header("Authorization", "Bearer " + this.secretKey)
                .header("Content-Type", "application/json")
                .header("User-Agent", "openfiliate-java/1.1.1")
                .POST(HttpRequest.BodyPublishers.ofString(jsonBody, StandardCharsets.UTF_8));
        if (idempotencyKey != null && !idempotencyKey.isBlank()) {
            builder.header("Idempotency-Key", idempotencyKey);
        }
        HttpResponse<String> resp = this.httpClient.send(builder.build(), HttpResponse.BodyHandlers.ofString());
        if (resp.statusCode() < 200 || resp.statusCode() >= 300) {
            throw new OpenFiliateApiException(
                    "OpenFiliate API POST " + path + " failed (" + resp.statusCode() + "): " + resp.body(),
                    resp.statusCode(),
                    resp.body(),
                    resp.headers().firstValue("X-Request-Id").orElse(null));
        }
        return resp.body();
    }

    public String refundConversion(String conversionId, String jsonBody, String idempotencyKey) throws Exception {
        String encoded = URLEncoder.encode(conversionId, StandardCharsets.UTF_8).replace("+", "%20");
        return postJson("/v1/conversions/" + encoded + "/refund", jsonBody, idempotencyKey);
    }
}
