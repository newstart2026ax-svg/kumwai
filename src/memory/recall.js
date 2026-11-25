/**
 * Kumwai — semantic recall (plain Node rebuild, Nov 24, 2026).
 *
 * REPLACES Mem0. The design, from the rebuild research (Nov 24):
 *
 * - The curated record is the file-based MEMORY.md + daily logs. The
 *   model reads them directly — they are the source of truth.
 * - Semantic recall is a JSON file holding OpenRouter
 *   text-embedding-3-small embeddings (1536 dims, $0.02/1M tokens) +
 *   cosine similarity in JS. No native modules, no ONNX, no local
 *   embedding model — the fastembed/onnxruntime trap is gone for good.
 *   At one user's volume (a few hundred facts) a JSON store is a
 *   non-problem: the whole file is tens of KB and loads in milliseconds.
 * - A failed write ERRORS LOUDLY. There is no silent-offline mode:
 *   learningStatus() reports online/offline WITH the exact reason, and
 *   every write path throws when it cannot land.
 *
 * Store shape (memory/recall.json):
 *   { "model": "openai/text-embedding-3-small", "dims": 1536,
 *     "items": [{ "text": "...", "vector": [...1536 floats...],
 *                  "added": "<iso>", "source": "learn-from-chats" }] }
 *
 * Dedupe: an item whose normalized text already exists is not stored
 * twice. Contradictions are NOT auto-resolved — a correction goes to
 * the block files (source of truth); recall is always read alongside
 * a block search so a stale vector cannot stand alone.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { env, hasModelKey } from '../config.js';
import { MEMORY_ROOT } from './blocks.js';
import { embed } from '../model.js';

export const RECALL_FILE = path.join(MEMORY_ROOT, 'recall.json');
export const EMBEDDING_MODEL = 'openai/text-embedding-3-small';
export const EMBEDDING_DIMS = 1536;

let cachedStore = null;
let cachedMtime = 0;

function normalize(text) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

async function loadStore() {
  let stat = null;
  try {
    stat = await fs.stat(RECALL_FILE);
  } catch {
    return { model: EMBEDDING_MODEL, dims: EMBEDDING_DIMS, items: [] };
  }
  if (cachedStore && cachedMtime === stat.mtimeMs) return cachedStore;
  let raw;
  try {
    raw = await fs.readFile(RECALL_FILE, 'utf8');
  } catch (err) {
    throw new Error(`Recall store unreadable at ${RECALL_FILE}: ${err.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Recall store is corrupt JSON at ${RECALL_FILE}: ${err.message}`);
  }
  if (!parsed || !Array.isArray(parsed.items)) {
    throw new Error(`Recall store has an unexpected shape at ${RECALL_FILE} — refusing to guess.`);
  }
  cachedStore = parsed;
  cachedMtime = stat.mtimeMs;
  return parsed;
}

async function saveStore(store) {
  await fs.mkdir(path.dirname(RECALL_FILE), { recursive: true });
  // Write-then-rename: a crash mid-write never leaves a half file.
  const tmp = `${RECALL_FILE}.tmp-${process.pid}`;
  await fs.writeFile(tmp, JSON.stringify(store), 'utf8');
  await fs.rename(tmp, RECALL_FILE);
  cachedStore = store;
  try {
    cachedMtime = (await fs.stat(RECALL_FILE)).mtimeMs;
  } catch {
    cachedMtime = 0;
  }
}

export function cosineSimilarity(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom === 0 ? 0 : dot / denom;
}

/**
 * LOUD health check — the replacement for Mem0's silent offline.
 * Returns { online, reason } where reason names the exact cause.
 * Online means: a key exists AND a real embedding call just succeeded
 * (dimension checked). Anything else is offline with the reason why.
 * Callers MUST report this status as the tool says it — a pasted
 * expectation is not evidence.
 */
export async function learningStatus({ fetchImpl = fetch } = {}) {
  if (!hasModelKey) {
    return { online: false, reason: 'No OPENROUTER_API_KEY — learning layer offline. Set the key to enable extraction and recall.' };
  }
  try {
    const vec = await embed('Kumwai health probe', { fetchImpl });
    if (!Array.isArray(vec) || vec.length !== EMBEDDING_DIMS) {
      return { online: false, reason: `Embedder returned ${Array.isArray(vec) ? vec.length : 'no'} dims, expected ${EMBEDDING_DIMS}.` };
    }
    // The store itself must be readable, or recall is not really up.
    await loadStore();
    return { online: true, reason: `Learning layer online (OpenRouter ${EMBEDDING_MODEL} embeddings, ${EMBEDDING_DIMS} dims; file record + JSON recall).` };
  } catch (err) {
    return { online: false, reason: `Learning layer offline: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * Store one learned fact's embedding. Returns { stored: true } or
 * { stored: false, reason } when it is an exact duplicate.
 * THROWS on any failure to embed or to write — never silently drops.
 */
export async function storeLearned(text, { source = 'learn-from-chats', fetchImpl = fetch } = {}) {
  const store = await loadStore();
  const norm = normalize(text);
  if (store.items.some(i => normalize(i.text) === norm)) {
    return { stored: false, reason: 'already recorded' };
  }
  const vector = await embed(text, { fetchImpl }); // throws when the embedder fails
  store.items.push({ text, vector, added: new Date().toISOString(), source });
  await saveStore(store); // throws when the write fails
  return { stored: true };
}

/** Semantic recall over learned facts. Empty list when the store is empty. THROWS when the store is corrupt. */
export async function recallLearned(query, limit = 5, { fetchImpl = fetch } = {}) {
  const store = await loadStore();
  if (store.items.length === 0) return [];
  const qvec = await embed(query, { fetchImpl });
  const scored = store.items.map(item => ({
    memory: item.text,
    score: cosineSimilarity(qvec, item.vector),
    added: item.added,
  }));
  return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** How many facts the recall store holds. */
export async function recallCount() {
  const store = await loadStore();
  return store.items.length;
}
