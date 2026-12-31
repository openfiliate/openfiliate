// Import for its side effect in tests that run the self-host hourly job: the exchange-rate sources answer
// "unavailable", so the test needs no network and uses the built-in rates.
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  if (/^https:\/\/(www\.ecb\.europa\.eu|cdn\.jsdelivr\.net)\//.test(url)) return new Response("offline", { status: 503 });
  return realFetch(input, init);
}) as typeof fetch;
