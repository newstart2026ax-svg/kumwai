/**
 * Kumwai — web tools (web-search, fetch-page).
 *
 * Read-only internet access, no API key, no card, no signup.
 * Search runs against DuckDuckGo Lite (plain HTML, browser UA) and the
 * results are parsed out of the page — no dependency, nothing to install.
 * fetch-page pulls one URL and returns its readable text.
 *
 * READ-ONLY BY DESIGN: neither tool sends, executes, changes state,
 * spends, or publishes anything. They are research reads — like reading
 * memory, not like running a command. So neither tool suspends for
 * approval, and neither needs a Tether permit. Anything Kumwai DOES
 * with what she finds — writing a dossier, drafting outreach, sending
 * anything — still goes through the normal permit path: workspace-file
 * and run-shell suspend for approval, and request-tether-permit comes
 * first. A search result is also never a fact on its own: verify a
 * claim against the source page (fetch-page) or a second source before
 * putting it in a dossier or a draft.
 *
 * Limits: search returns at most 10 results; pages are capped at
 * 12,000 characters of text. fetch-page refuses non-http(s) URLs and
 * localhost/private addresses — the open internet only.
 */
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

const BROWSER_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

const FETCH_TIMEOUT_MS = 15_000;
const MAX_PAGE_BYTES = 512_000;
const MAX_PAGE_CHARS = 12_000;

function decodeEntities(text: string): string {
  return text
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x2F;/g, '/')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCharCode(parseInt(n, 16)));
}

function stripTags(html: string): string {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<(br|p|div|tr|h[1-6]|li)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

async function fetchText(url: string): Promise<{ ok: boolean; status: number; text: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html,application/xhtml+xml' },
      signal: ctrl.signal,
      redirect: 'follow',
    });
    const buf = Buffer.from(await res.arrayBuffer());
    const text = buf.subarray(0, MAX_PAGE_BYTES).toString('utf8');
    return { ok: res.ok, status: res.status, text };
  } finally {
    clearTimeout(timer);
  }
}

interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

/**
 * Parse DuckDuckGo Lite results. Links look like:
 *   <a rel="nofollow" href="//duckduckgo.com/l/?uddg=<encoded-url>&rut=..." class='result-link'>Title</a>
 * Snippets live in:
 *   <td class='result-snippet'> ... </td>
 * Links and snippets appear in the same order, so they pair up by index.
 */
function parseDuckDuckGoLite(html: string): SearchResult[] {
  const linkRe =
    /<a rel="nofollow" href="\/\/duckduckgo\.com\/l\/\?uddg=([^"&]+)[^>]*class='result-link'>([^<]+)<\/a>/g;
  const snippetRe = /<td class='result-snippet'>([\s\S]*?)<\/td>/g;
  const links: { title: string; url: string }[] = [];
  const snippets: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(html)) !== null) {
    let url = '';
    try {
      url = decodeURIComponent(m[1]);
    } catch {
      url = m[1];
    }
    links.push({ title: decodeEntities(m[2].trim()), url });
  }
  while ((m = snippetRe.exec(html)) !== null) {
    snippets.push(stripTags(m[1]).slice(0, 300));
  }
  return links.map((link, i) => ({
    title: link.title,
    url: link.url,
    snippet: snippets[i] ?? '',
  }));
}

export const webSearchTool = createTool({
  id: 'web-search',
  description:
    'Search the internet (DuckDuckGo, no key needed). Returns a short list of results — title, URL, snippet — for one query. READ-ONLY: it fetches public pages and reports what they say; it sends, changes, and spends nothing, so it needs no permit. A search result is a lead, not a fact: verify anything that matters by opening the source with fetch-page or a second source before putting it in a dossier or a draft.',
  inputSchema: z.object({
    query: z.string().min(1).describe('Search query, e.g. "hospital AI agent data breach November 2026".'),
    count: z
      .number()
      .int()
      .min(1)
      .max(10)
      .optional()
      .describe('How many results to return, 1–10. Default 8.'),
  }),
  outputSchema: z.object({
    status: z.string(),
    query: z.string().optional(),
    results: z
      .array(z.object({ title: z.string(), url: z.string(), snippet: z.string() }))
      .optional(),
    detail: z.string().optional(),
  }),
  execute: async input => {
    const query = input.query.trim();
    const count = input.count ?? 8;
    const url = `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`;
    let fetched: { ok: boolean; status: number; text: string };
    try {
      fetched = await fetchText(url);
    } catch (err) {
      return {
        status: 'failed',
        query,
        detail: `Search request failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    if (!fetched.ok) {
      return { status: 'failed', query, detail: `DuckDuckGo returned HTTP ${fetched.status}.` };
    }
    const results = parseDuckDuckGoLite(fetched.text).slice(0, count);
    return { status: 'ok', query, results };
  },
});

function isPublicHttpUrl(raw: string): { ok: boolean; reason?: string } {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, reason: 'Not a valid URL.' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { ok: false, reason: 'Only http(s) URLs.' };
  }
  const host = u.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host === '0.0.0.0' ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host === '[::1]'
  ) {
    return { ok: false, reason: 'Local and private addresses are refused.' };
  }
  return { ok: true };
}

export const fetchPageTool = createTool({  id: 'fetch-page',
  description:
    'Fetch one public web page and return its readable text (title + body, capped at 12,000 characters). Use it to verify a search result against its source, or to read a company page, a breach disclosure, or a pricing page. READ-ONLY: it reads a public page and reports what it says; it sends, changes, and spends nothing, so it needs no permit. Only public http(s) URLs — local and private addresses are refused.',
  inputSchema: z.object({
    url: z.string().min(1).describe('Full http(s) URL of the page to read.'),
  }),
  outputSchema: z.object({
    status: z.string(),
    url: z.string().optional(),
    title: z.string().optional(),
    text: z.string().optional(),
    truncated: z.boolean().optional(),
    detail: z.string().optional(),
  }),
  execute: async input => {
    const check = isPublicHttpUrl(input.url.trim());
    if (!check.ok) {
      return { status: 'refused', url: input.url, detail: check.reason };
    }
    let fetched: { ok: boolean; status: number; text: string };
    try {
      fetched = await fetchText(input.url.trim());
    } catch (err) {
      return {
        status: 'failed',
        url: input.url,
        detail: `Fetch failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    if (!fetched.ok) {
      return { status: 'failed', url: input.url, detail: `Page returned HTTP ${fetched.status}.` };
    }
    const titleMatch = fetched.text.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleMatch ? stripTags(titleMatch[1]).slice(0, 200) : '';
    const body = fetched.text.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
    const text = stripTags(body ? body[1] : fetched.text);
    const truncated = text.length > MAX_PAGE_CHARS;
    return {
      status: 'ok',
      url: input.url,
      title,
      text: truncated ? text.slice(0, MAX_PAGE_CHARS) : text,
      truncated,
    };
  },
});

/**
 * Verify-url — the deterministic check (loop layer, Nov 24, 2026).
 *
 * "Don't loop on confidence, loop on evidence." A search result is a
 * lead, not a fact: before any URL is cited as live — in a dossier, a
 * draft, or an answer — this tool checks it with a real request and
 * reports the HTTP status it actually got. No model judgement: live
 * means the server answered 2xx; anything else is dead, and the
 * feedback says what was expected, what was seen, and what to do next.
 *
 * HEAD first (cheap), GET fallback (some servers refuse HEAD). Same
 * public-URL rules as fetch-page: no localhost, no private addresses.
 * One check, no retries — a dead URL is a dead URL, not a reason to
 * keep trying. READ-ONLY, like the other web tools: no permit needed.
 */
export const verifyUrlTool = createTool({
  id: 'verify-url',
  description:
    'Check whether a URL is actually live, with a real request. Returns live/dead plus the HTTP status and the final URL after redirects. Use it before citing any URL as a source in a dossier or draft — a search snippet is a lead, not a fact, and an unchecked URL is not a source. READ-ONLY: it reads nothing but the response status, so it needs no permit.',
  inputSchema: z.object({
    url: z.string().min(1).describe('Full http(s) URL to check.'),
  }),
  outputSchema: z.object({
    status: z.string(),
    url: z.string().optional(),
    finalUrl: z.string().optional(),
    httpStatus: z.number().optional(),
    detail: z.string().optional(),
  }),
  execute: async input => {
    const raw = input.url.trim();
    const check = isPublicHttpUrl(raw);
    if (!check.ok) {
      return { status: 'refused', url: raw, detail: check.reason };
    }
    const attempt = async (method: string): Promise<{ ok: boolean; status: number; url: string }> => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10_000);
      try {
        const res = await fetch(raw, {
          method,
          headers: { 'User-Agent': BROWSER_UA },
          signal: ctrl.signal,
          redirect: 'follow',
        });
        // Drain the body so the connection closes cleanly; GETs of a
        // page can be large, so cap what we read.
        if (method === 'GET') {
          const buf = Buffer.from(await res.arrayBuffer());
          void buf;
        }
        return { ok: res.ok, status: res.status, url: res.url || raw };
      } finally {
        clearTimeout(timer);
      }
    };
    try {
      let res = await attempt('HEAD');
      if (res.status === 405 || res.status === 501) res = await attempt('GET');
      if (res.ok) {
        return { status: 'live', url: raw, finalUrl: res.url, httpStatus: res.status };
      }
      return {
        status: 'dead',
        url: raw,
        finalUrl: res.url,
        httpStatus: res.status,
        detail:
          `FAILED verify-url\nEXPECTED HTTP 200\nSAW HTTP ${res.status}\nNEXT Do not cite this URL; find another source or report the claim as unverified.`,
      };
    } catch (err) {
      return {
        status: 'failed',
        url: raw,
        detail:
          `FAILED verify-url\nEXPECTED HTTP 200\nSAW ${err instanceof Error ? err.message : String(err)}\nNEXT Do not cite this URL; find another source or report the claim as unverified.`,
      };
    }
  },
});
