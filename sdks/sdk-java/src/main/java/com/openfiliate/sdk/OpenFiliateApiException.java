package com.openfiliate.sdk;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * An error answer from the OpenFiliate API. It is a {@link RuntimeException} with the same message
 * as before, so existing catch blocks keep working; it also carries the API's error details.
 */
public final class OpenFiliateApiException extends RuntimeException {
    private final int status;
    private final String code;
    private final String apiMessage;
    private final String requestId;
    private final String docUrl;
    private final String body;

    public OpenFiliateApiException(String message, int status, String body, String requestId) {
        super(message);
        this.status = status;
        this.body = body == null ? "" : body;
        String c = field(this.body, "code");
        String m = field(this.body, "message");
        String r = field(this.body, "request_id");
        this.code = c != null ? c : "http_" + status;
        this.apiMessage = m != null ? m : this.body;
        this.requestId = r != null ? r : requestId;
        this.docUrl = field(this.body, "doc_url");
    }

    /** Reads a flat string field from the JSON body without a JSON library (the SDK has no dependencies). */
    private static String field(String json, String name) {
        Matcher mt = Pattern.compile("\"" + Pattern.quote(name) + "\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"").matcher(json);
        if (!mt.find()) return null;
        return mt.group(1).replace("\\\"", "\"").replace("\\/", "/").replace("\\\\", "\\");
    }

    public int getStatus() { return status; }
    public String getCode() { return code; }
    public String getApiMessage() { return apiMessage; }
    public String getRequestId() { return requestId; }
    public String getDocUrl() { return docUrl; }
    public String getBody() { return body; }
}
