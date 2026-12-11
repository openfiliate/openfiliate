<?php

declare(strict_types=1);

namespace OpenFiliate;

use RuntimeException;

/**
 * Thread/FPM-safe Official OpenFiliate PHP 8.1+ Server SDK (Laravel, Symfony, WordPress/WooCommerce).
 */
final class OpenFiliateClient
{
    private string $baseUrl;

    public function __construct(
        private readonly string $secretKey,
        string $baseUrl = 'https://app.openfiliate.com',
        private readonly int $timeoutSeconds = 10,
    ) {
        if ($secretKey === '' || str_contains($secretKey, "\r") || str_contains($secretKey, "\n")) {
            throw new RuntimeException('Valid OpenFiliate secretKey ("of_sk_...") is required.');
        }
        $this->baseUrl = rtrim($baseUrl, '/');
    }

    /**
     * Reads first-party Safari ITP attribution cookies from $_COOKIE or an explicit cookie array.
     *
     * @param array<string, string> $cookies
     * @return array{clickId: ?string, firstClickId: ?string, couponCode: ?string}
     */
    public static function readAttributionCookies(array $cookies): array
    {
        $clickId = $cookies['_of_clk'] ?? $cookies['_of_clk_js'] ?? null;
        $firstClickId = $cookies['_of_fclk'] ?? null;
        $rawCoupon = $cookies['_of_cpn'] ?? null;
        $couponCode = $rawCoupon !== null
            ? strtoupper((string) preg_replace('/[^A-Za-z0-9_-]/', '', $rawCoupon))
            : null;
        return [
            'clickId' => $clickId !== '' ? $clickId : null,
            'firstClickId' => $firstClickId !== '' ? $firstClickId : null,
            'couponCode' => $couponCode !== '' ? $couponCode : null,
        ];
    }

    /**
     * Verifies `OpenFiliate-Signature: t=<sec>,v1=<hex>` against raw `file_get_contents('php://input')` bytes
     * using constant-time `hash_equals` and dual-secret rotation support.
     *
     * @return array<string, mixed>
     */
    public static function verifyAndParseWebhook(
        string $rawBody,
        ?string $signatureHeader,
        string $webhookSecret,
        int $toleranceSeconds = 300,
    ): array {
        if ($signatureHeader === null || $signatureHeader === '' || $webhookSecret === '') {
            throw new RuntimeException('Missing OpenFiliate-Signature header or webhook secret.');
        }
        $timestamp = null;
        $v1Signatures = [];
        foreach (explode(',', $signatureHeader) as $part) {
            $trimmed = trim($part);
            if (str_starts_with($trimmed, 't=')) {
                $rawTs = substr($trimmed, 2);
                if ($rawTs === '' || !ctype_digit($rawTs)) {
                    throw new RuntimeException('Malformed OpenFiliate-Signature timestamp.');
                }
                $timestamp = (int) $rawTs;
            } elseif (str_starts_with($trimmed, 'v1=')) {
                $v1Signatures[] = strtolower(substr($trimmed, 3));
            }
        }
        if ($timestamp === null || $v1Signatures === []) {
            throw new RuntimeException('Malformed OpenFiliate-Signature header.');
        }
        if ($toleranceSeconds > 0 && abs(time() - $timestamp) > $toleranceSeconds) {
            throw new RuntimeException('OpenFiliate webhook timestamp outside replay tolerance window.');
        }
        $expected = hash_hmac('sha256', $timestamp . '.' . $rawBody, $webhookSecret);
        $matched = false;
        foreach ($v1Signatures as $candidate) {
            if (hash_equals($expected, $candidate)) {
                $matched = true;
                break;
            }
        }
        if (!$matched) {
            throw new RuntimeException('Invalid OpenFiliate-Signature HMAC digest (pass raw unparsed body).');
        }
        /** @var array<string, mixed> $decoded */
        $decoded = json_decode($rawBody, true, 512, JSON_THROW_ON_ERROR);
        return $decoded;
    }

    /** @param array<string, mixed> $payload @return array<string, mixed> */
    public function upsertCustomer(array $payload): array
    {
        return $this->request('POST', '/v1/customers', $payload);
    }

    /** @param array<string, mixed> $payload @return array<string, mixed> */
    public function recordConversion(array $payload): array
    {
        $idem = (string) ($payload['idempotencyKey'] ?? $payload['externalEventId'] ?? ('php:' . ($payload['externalOrderId'] ?? '')));
        return $this->request('POST', '/v1/conversions', $payload, $idem !== '' ? $idem : null);
    }

    /**
     * 'reason' is required (3-500 characters). Pass your payment provider's refund id as
     * 'externalRefundId' (or an 'idempotencyKey') so a retried partial refund is applied once.
     *
     * @param array<string, mixed> $payload @return array<string, mixed>
     */
    public function refundConversion(string $conversionId, array $payload): array
    {
        $reason = trim((string) ($payload['reason'] ?? ''));
        if (mb_strlen($reason) < 3 || mb_strlen($reason) > 500) {
            // A RuntimeException like every other SDK error, so existing catch blocks still catch it.
            throw new RuntimeException("'reason' is required: say why in 3-500 characters (the partner sees it on their adjustment notice).");
        }
        $payload['reason'] = $reason;
        $idem = isset($payload['idempotencyKey'])
            ? (string) $payload['idempotencyKey']
            : (isset($payload['externalRefundId']) ? (string) $payload['externalRefundId'] : null);
        return $this->request('POST', '/v1/conversions/' . rawurlencode($conversionId) . '/refund', $payload, $idem);
    }

    /** @param array<string, mixed>|null $body @return array<string, mixed> */
    private function request(string $method, string $path, ?array $body = null, ?string $idempotencyKey = null): array
    {
        $headers = [
            'Authorization: Bearer ' . $this->secretKey,
            'Content-Type: application/json',
            'User-Agent: openfiliate-php/1.1.1',
        ];
        if ($idempotencyKey !== null && $idempotencyKey !== '') {
            if (str_contains($idempotencyKey, "\r") || str_contains($idempotencyKey, "\n")) {
                throw new RuntimeException('Invalid Idempotency-Key header: CR/LF characters are forbidden.');
            }
            $headers[] = 'Idempotency-Key: ' . $idempotencyKey;
        }
        $ctx = stream_context_create([
            'http' => [
                'method' => $method,
                'header' => implode("\r\n", $headers),
                'content' => $body !== null ? json_encode($body, JSON_THROW_ON_ERROR) : '',
                'timeout' => $this->timeoutSeconds,
                'ignore_errors' => true,
                'follow_location' => 0,
            ],
        ]);
        $raw = file_get_contents($this->baseUrl . $path, false, $ctx);
        if ($raw === false) {
            throw new RuntimeException("OpenFiliate network request failed: {$method} {$path}");
        }
        $statusLine = $http_response_header[0] ?? 'HTTP/1.1 500';
        preg_match('/\s(\d{3})\s?/', $statusLine, $m);
        $status = isset($m[1]) ? (int) $m[1] : 500;
        if ($status < 200 || $status >= 300) {
            $requestId = null;
            foreach ($http_response_header ?? [] as $line) {
                if (stripos($line, 'x-request-id:') === 0) {
                    $requestId = trim(substr($line, 13));
                }
            }
            throw new OpenFiliateApiException("OpenFiliate API {$method} {$path} failed ({$status}): {$raw}", $status, $raw, $requestId);
        }
        /** @var array<string, mixed> $decoded */
        $decoded = $raw !== '' ? json_decode($raw, true, 512, JSON_THROW_ON_ERROR) : [];
        return $decoded;
    }
}
