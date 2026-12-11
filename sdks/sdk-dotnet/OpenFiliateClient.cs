using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace OpenFiliate.Sdk;

/// <summary>
/// An error answer from the OpenFiliate API. It is an <see cref="HttpRequestException"/> with the same
/// message as before, so existing catch blocks keep working; it also carries the API's error details.
/// </summary>
public sealed class OpenFiliateApiException : HttpRequestException
{
    public int Status { get; }
    public string Code { get; }
    public string ApiMessage { get; }
    public string? RequestId { get; }
    public string? DocUrl { get; }

    public OpenFiliateApiException(string message, int status, string code, string apiMessage, string? requestId, string? docUrl)
        : base(message, null, (System.Net.HttpStatusCode)status)
    {
        Status = status;
        Code = code;
        ApiMessage = apiMessage;
        RequestId = requestId;
        DocUrl = docUrl;
    }

    internal static OpenFiliateApiException From(string method, string path, HttpResponseMessage resp, string body)
    {
        var status = (int)resp.StatusCode;
        string code = $"http_{status}", apiMessage = body;
        string? requestId = resp.Headers.TryGetValues("X-Request-Id", out var ids) ? ids.FirstOrDefault() : null;
        string? docUrl = null;
        try
        {
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.ValueKind == JsonValueKind.Object && doc.RootElement.TryGetProperty("error", out var err) && err.ValueKind == JsonValueKind.Object)
            {
                if (err.TryGetProperty("code", out var c) && c.ValueKind == JsonValueKind.String) code = c.GetString()!;
                if (err.TryGetProperty("message", out var m) && m.ValueKind == JsonValueKind.String) apiMessage = m.GetString()!;
                if (err.TryGetProperty("request_id", out var r) && r.ValueKind == JsonValueKind.String) requestId = r.GetString();
                if (err.TryGetProperty("doc_url", out var d) && d.ValueKind == JsonValueKind.String) docUrl = d.GetString();
            }
        }
        catch (JsonException) { }
        return new OpenFiliateApiException($"OpenFiliate API {method} {path} failed ({status}): {body}", status, code, apiMessage, requestId, docUrl);
    }
}

/// <summary>
/// Thread-safe .NET 8+ Server SDK for OpenFiliate (ASP.NET Core Minimal APIs, Controllers, Workers).
/// </summary>
public sealed class OpenFiliateClient
{
    private readonly HttpClient _http;
    private readonly string _baseUrl;
    private readonly string _secretKey;
    private const string UserAgent = "openfiliate-dotnet/1.1.1";

    public OpenFiliateClient(string secretKey, string baseUrl = "https://app.openfiliate.com", HttpClient? httpClient = null)
    {
        if (string.IsNullOrWhiteSpace(secretKey))
            throw new ArgumentException("OpenFiliate secretKey ('of_sk_...') is required.", nameof(secretKey));

        _baseUrl = baseUrl.TrimEnd('/');
        _secretKey = secretKey;
        // A caller-supplied HttpClient is shared (often from IHttpClientFactory): never change its
        // default headers. The key and user agent go on each request instead.
        _http = httpClient ?? new HttpClient { Timeout = TimeSpan.FromSeconds(10) };
    }

    public static bool VerifyWebhookSignature(ReadOnlySpan<byte> rawBody, string? signatureHeader, string webhookSecret, int toleranceSeconds = 300)
    {
        if (string.IsNullOrWhiteSpace(signatureHeader) || string.IsNullOrEmpty(webhookSecret))
            return false;

        long? ts = null;
        var v1Sigs = new List<byte[]>();
        foreach (var rawPart in signatureHeader.Split(','))
        {
            var part = rawPart.Trim();
            if (part.StartsWith("t=") && long.TryParse(part.AsSpan(2), out var parsedTs))
                ts = parsedTs;
            else if (part.StartsWith("v1=") && part.Length > 3)
            {
                try { v1Sigs.Add(Convert.FromHexString(part.AsSpan(3))); } catch { }
            }
        }
        if (ts is null || v1Sigs.Count == 0)
            return false;
        if (toleranceSeconds > 0 && Math.Abs(DateTimeOffset.UtcNow.ToUnixTimeSeconds() - ts.Value) > toleranceSeconds)
            return false;

        var prefixBytes = Encoding.UTF8.GetBytes($"{ts.Value}.");
        var message = new byte[prefixBytes.Length + rawBody.Length];
        prefixBytes.CopyTo(message, 0);
        rawBody.CopyTo(message.AsSpan(prefixBytes.Length));

        var expected = HMACSHA256.HashData(Encoding.UTF8.GetBytes(webhookSecret), message);
        return v1Sigs.Any(cand => CryptographicOperations.FixedTimeEquals(expected, cand));
    }

    public async Task<JsonDocument> RecordConversionAsync(object payload, string idempotencyKey, CancellationToken ct = default)
    {
        using var req = new HttpRequestMessage(HttpMethod.Post, $"{_baseUrl}/v1/conversions")
        {
            Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json")
        };
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _secretKey);
        req.Headers.TryAddWithoutValidation("User-Agent", UserAgent);
        if (!string.IsNullOrWhiteSpace(idempotencyKey))
            req.Headers.TryAddWithoutValidation("Idempotency-Key", idempotencyKey);

        using var resp = await _http.SendAsync(req, ct);
        var body = await resp.Content.ReadAsStringAsync(ct);
        if (!resp.IsSuccessStatusCode)
            throw OpenFiliateApiException.From("POST", "/v1/conversions", resp, body);
        return JsonDocument.Parse(string.IsNullOrEmpty(body) ? "{}" : body);
    }
}
