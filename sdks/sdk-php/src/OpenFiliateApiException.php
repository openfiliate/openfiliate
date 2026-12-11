<?php

declare(strict_types=1);

namespace OpenFiliate;

use RuntimeException;

/**
 * An error answer from the OpenFiliate API. It is a RuntimeException with the same message as
 * before, so existing catch blocks keep working; it also carries the API's error details.
 */
final class OpenFiliateApiException extends RuntimeException
{
    public readonly string $errorCode;
    public readonly string $apiMessage;
    public readonly ?string $requestId;
    public readonly ?string $docUrl;

    public function __construct(
        string $message,
        public readonly int $status,
        public readonly string $body,
        ?string $requestId = null,
    ) {
        parent::__construct($message, $status);
        $errorCode = 'http_' . $status;
        $apiMessage = $body;
        $docUrl = null;
        $decoded = json_decode($body, true);
        $err = is_array($decoded) && isset($decoded['error']) && is_array($decoded['error']) ? $decoded['error'] : null;
        if ($err !== null) {
            if (isset($err['code']) && is_string($err['code'])) {
                $errorCode = $err['code'];
            }
            if (isset($err['message']) && is_string($err['message'])) {
                $apiMessage = $err['message'];
            }
            if (isset($err['request_id']) && is_string($err['request_id'])) {
                $requestId = $err['request_id'];
            }
            if (isset($err['doc_url']) && is_string($err['doc_url'])) {
                $docUrl = $err['doc_url'];
            }
        }
        $this->errorCode = $errorCode;
        $this->apiMessage = $apiMessage;
        $this->requestId = $requestId;
        $this->docUrl = $docUrl;
    }
}
