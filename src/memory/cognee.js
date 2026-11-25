/**
 * Kumwai — Cognee memory adapter (plain Node rebuild, Nov 25, 2026).
 *
 * Seth's Nov 25 pick: replace Mastra/Mem0 with Cognee (open-source,
 * local-first) as the learning/memory layer. This file is the adapter.
 *
 * WHAT COGNEE IS HERE — read this before changing it:
 *
 * - Cognee is Python-first. The TS client is a thin client to a
 *   Python API server, not a native TS library. This adapter is a
 *   plain `fetch` client to that server's documented HTTP API:
 *   POST /api/v1/remember, POST /api/v1/recall, POST /api/v1/forget,
 *   POST /api/v1/add, POST /api/v1/cognify, POST /api/v1/search
 *   (docs.cognee.ai, Nov 2026). The recall endpoint requires a
 *   `query` field and returns 400 without it.
 * - Cognee is NOT installed here and NOT co-resident on the 1GB live
 *   box. The Nov 24 research flagged it MARGINAL on 1GB: a Python
 *   service + Postgres (Cognee 1.0 runs the whole layer on a single
 *   Postgres: pgvector + Postgres graph backend) alongside Node on
 *   1GB. Nothing in this file installs, starts, or requires Cognee
 *   or Postgres. When COGNEE_URL is unset (the default), every
 *   function below reports Cognee offline WITH the reason, and the
 *   file + JSON recall in recall.js stays the primary memory.
 * - The COGX import path is the 1GB-safe way Cognee knowledge gets
 *   in: scripts/cogx-import.js reads a COGX archive (the open
 *   exchange format; Cognee ships source adapters for Zep/Graphiti,
 *   Mem0, Letta, LangMem) and lands its facts in the curated
 *   learning set as files — no live Cognee service needed.
 * - Cognee is OPTIONAL and never silent. A failed Cognee call
 *   throws (remember/recall) or reports offline with the reason
 *   (status). Callers must surface that, never pretend Cognee
 *   answered when it did not. A Cognee failure never breaks the
 *   file-memory path: search-memory still returns block + JSON
 *   recall hits.
 *
 * Config (env, see src/config.js):
 *   COGNEE_URL      base URL of the Cognee server, e.g. http://127.0.0.1:8000
 *   COGNEE_DATASET  dataset name, default "kumwai-main"
 *   COGNEE_API_TOKEN optional bearer token
 */
import { env } from '../config.js';

export const COGNEE_FIT_NOTE =
  'Cognee is an optional external service, not co-resident on the 1GB live box (Python service + Postgres on 1GB is marginal per the Nov 24 research). Primary memory is the file record + JSON recall in recall.js; Cognee knowledge arrives via the COGX import path (scripts/cogx-import.js) unless COGNEE_URL points at a server running elsewhere.';

/** Normalised Cognee config. `configured` is false when no URL is set. */
export function cogneeConfig() {
  const baseUrl = (env.COGNEE_URL ?? '').trim().replace(/\/+$/, '');
  return {
    baseUrl,
    dataset: (env.COGNEE_DATASET ?? 'kumwai-main').trim() || 'kumwai-main',
    token: (env.COGNEE_API_TOKEN ?? '').trim(),
    configured: baseUrl.length > 0,
  };
}

function authHeaders(cfg) {
  const headers = { 'Content-Type': 'application/json' };
  if (cfg.token) headers.Authorization = `Bearer ${cfg.token}`;
  return headers;
}

async function postJson(cfg, route, body, { fetchImpl = fetch } = {}) {
  let res;
  try {
    res = await fetchImpl(`${cfg.baseUrl}${route}`, {
      method: 'POST',
      headers: authHeaders(cfg),
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw new Error(`Cognee request to ${route} failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!res.ok) {
    let detail = '';
    try {
      const text = await res.text();
      detail = text ? ` — ${text.slice(0, 200)}` : '';
    } catch {
      // No body to read; the status is the signal.
    }
    throw new Error(`Cognee ${route} returned HTTP ${res.status}${detail}`);
  }
  try {
    return await res.json();
  } catch {
    return null;
  }
}

/**
 * LOUD status check for the Cognee layer — same contract as
 * learningStatus() in recall.js: { configured, online, reason }.
 * - Not configured: offline, reason says so, and names the fallback.
 * - Configured: a reachability probe to the server. Any HTTP response
 *   (even 404 — Cognee documents no public /health route, so a 404
 *   still proves a server is listening) counts as reachable; a
 *   network error is offline with the error. This probe never calls
 *   remember/recall, so it cannot write or spend anything.
 */
export async function cogneeStatus({ fetchImpl = fetch } = {}) {
  const cfg = cogneeConfig();
  if (!cfg.configured) {
    return {
      configured: false,
      online: false,
      reason: 'Cognee not configured (COGNEE_URL unset). File + JSON recall is the primary memory. Set COGNEE_URL to a Cognee server running elsewhere to enable it.',
      fit: COGNEE_FIT_NOTE,
    };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const res = await fetchImpl(`${cfg.baseUrl}/health`, {
      method: 'GET',
      headers: cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {},
      signal: controller.signal,
    });
    return {
      configured: true,
      online: true,
      reason: `Cognee server reachable at ${cfg.baseUrl} (probe answered HTTP ${res.status}; Cognee documents no public /health route, so any HTTP answer proves the server is listening). Dataset: ${cfg.dataset}. ${COGNEE_FIT_NOTE}`,
      fit: COGNEE_FIT_NOTE,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      configured: true,
      online: false,
      reason: `Cognee server at ${cfg.baseUrl} unreachable: ${msg}. File + JSON recall is still the primary memory.`,
      fit: COGNEE_FIT_NOTE,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Remember one piece of text in Cognee (POST /api/v1/remember).
 * THROWS when Cognee is not configured or the call fails — never
 * silently drops. Callers that need a soft path should check
 * cogneeStatus() first.
 */
export async function cogneeRemember(text, { dataset, fetchImpl = fetch } = {}) {
  const cfg = cogneeConfig();
  if (!cfg.configured) {
    throw new Error('Cognee not configured (COGNEE_URL unset) — cannot remember into Cognee. Use the file record instead.');
  }
  if (!text || !text.trim()) throw new Error('cogneeRemember called with empty text — refusing to store nothing.');
  return postJson(cfg, '/api/v1/remember', { data: text.trim(), dataset_name: dataset ?? cfg.dataset }, { fetchImpl });
}

/**
 * Recall from Cognee (POST /api/v1/recall). Returns the raw Cognee
 * payload plus a normalised `texts` list (best-effort extraction
 * across the shapes Cognee returns). THROWS when Cognee is not
 * configured or the call fails.
 */
export async function cogneeRecall(query, { topK = 5, fetchImpl = fetch } = {}) {
  const cfg = cogneeConfig();
  if (!cfg.configured) {
    throw new Error('Cognee not configured (COGNEE_URL unset) — cannot recall from Cognee. Use the file record instead.');
  }
  if (!query || !query.trim()) throw new Error('cogneeRecall called with an empty query — Cognee rejects requests without a query (HTTP 400).');
  const raw = await postJson(cfg, '/api/v1/recall', { query: query.trim(), top_k: topK }, { fetchImpl });
  const texts = [];
  const collect = value => {
    if (typeof value === 'string' && value.trim()) texts.push(value.trim());
    else if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === 'object') {
      for (const key of ['answer', 'text', 'content', 'result']) {
        if (typeof value[key] === 'string' && value[key].trim()) texts.push(value[key].trim());
      }
      if (Array.isArray(value.results)) value.results.forEach(collect);
      if (Array.isArray(value.items)) value.items.forEach(collect);
    }
  };
  collect(raw);
  return { raw, texts: [...new Set(texts)].slice(0, topK) };
}

/**
 * Forget in Cognee (POST /api/v1/forget). Destructive by design —
 * exposed here so a caller can wire it behind the permit seam, never
 * called implicitly. THROWS when not configured or on failure.
 */
export async function cogneeForget({ dataset, fetchImpl = fetch } = {}) {
  const cfg = cogneeConfig();
  if (!cfg.configured) {
    throw new Error('Cognee not configured (COGNEE_URL unset) — cannot forget in Cognee.');
  }
  return postJson(cfg, '/api/v1/forget', { dataset_name: dataset ?? cfg.dataset }, { fetchImpl });
}
