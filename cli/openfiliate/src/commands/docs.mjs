/** docs: search the documentation and read pages as Markdown. Needs no sign-in. */
import { DOCS_URL } from "../config.mjs";
import { CliError, EXIT, usageError } from "../output.mjs";

async function fetchText(io, url, accept) {
  let res;
  try {
    res = await io.fetch(url, { headers: { Accept: accept }, redirect: "follow", signal: AbortSignal.timeout(20_000) });
  } catch (err) {
    throw new CliError(`Could not reach ${new URL(url).host} (${err && err.message ? err.message : "network error"})`, {
      exitCode: EXIT.NETWORK,
      code: "network_error",
      hint: "Check your connection and try again.",
    });
  }
  return { res, text: await res.text() };
}

export async function docs(c) {
  const [, sub, ...rest] = c.args._;
  if (!sub) throw usageError("Say what to look for", 'Use: openfiliate docs "verify webhook signature", or openfiliate docs read webhooks');

  if (sub === "read") {
    const page = String(rest[0] || "").replace(/^https:\/\/docs\.openfiliate\.com\/+/, "").replace(/[#?].*$/, "").replace(/\.md$/, "").replace(/^\/+|\/+$/g, "");
    if (!page) throw usageError("Missing page", "Use: openfiliate docs read <page>, with a page from `openfiliate docs <words>`");
    if (!/^[A-Za-z0-9/_-]+$/.test(page)) throw usageError(`"${page}" is not a docs page`, "Find pages with `openfiliate docs <words>`.");
    const url = `${DOCS_URL}/${page}.md`;
    const { res, text } = await fetchText(c.io, url, "text/markdown");
    if (!res.ok) {
      throw new CliError(res.status === 404 ? `No docs page "${page}"` : `The docs answered HTTP ${res.status}`, {
        exitCode: res.status >= 500 ? EXIT.NETWORK : EXIT.API,
        code: res.status === 404 ? "doc_not_found" : `http_${res.status}`,
        status: res.status,
        hint: "Find pages with `openfiliate docs <words>`.",
      });
    }
    if (c.out.json) c.out.printJson({ page, url, markdown: text });
    else c.out.data(text);
    return EXIT.OK;
  }

  const query = (sub === "search" ? rest : [sub, ...rest]).join(" ").trim();
  if (query.length < 2) throw usageError("Say what to look for", 'Use: openfiliate docs "verify webhook signature"');
  const { res, text } = await fetchText(c.io, `${DOCS_URL}/.well-known/search?q=${encodeURIComponent(query)}`, "application/json");
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    // handled below
  }
  if (!res.ok || !body || !Array.isArray(body.results)) {
    throw new CliError(`The docs search answered HTTP ${res.status}`, {
      exitCode: EXIT.NETWORK,
      code: "docs_search_failed",
      status: res.status,
      hint: `Every page is listed at ${DOCS_URL}/llms.txt`,
    });
  }
  if (c.out.json) {
    c.out.printJson(body);
    return EXIT.OK;
  }
  if (!body.results.length) {
    c.out.data(`No page matched "${query}". Every page: ${DOCS_URL}/llms.txt`);
    return EXIT.OK;
  }
  c.out.data(
    body.results
      .map((r) => {
        const page = String(r.markdown_url || r.url).replace(`${DOCS_URL}/`, "").replace(/\.md$/, "");
        return `${r.title}${r.section ? ` › ${r.section}` : ""}\n  ${r.snippet}\n  openfiliate docs read ${page}`;
      })
      .join("\n\n"),
  );
  return EXIT.OK;
}
