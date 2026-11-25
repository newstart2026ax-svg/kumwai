/**
 * Kumwai — configuration (plain Node rebuild, Nov 24, 2026).
 *
 * Everything secret comes from the environment. Nothing is committed here.
 * No validation library: plain checks, plain errors, no dependency.
 * Seth supplies keys through secure entry; until then the build boots,
 * the agent loads, and live model calls report the missing key instead
 * of failing obscurely.
 */

function envStr(name, fallback) {
  const v = process.env[name];
  return v !== undefined && v !== '' ? v : fallback;
}

export const env = {
  /** OpenRouter API key — the live model provider (Nov 22, 2026). */
  OPENROUTER_API_KEY: envStr('OPENROUTER_API_KEY', ''),
  /** Model id on OpenRouter. Qwen3 32B is the live model. */
  OPENROUTER_MODEL: envStr('OPENROUTER_MODEL', 'qwen/qwen3-32b'),
  /** Embeddings model on OpenRouter. text-embedding-3-small, 1536 dims. */
  OPENROUTER_EMBED_MODEL: envStr('OPENROUTER_EMBED_MODEL', 'openai/text-embedding-3-small'),
  /** Groq API key — kept for reference only. The rebuild extracts with
   * OpenRouter (learn-from-chats), not Groq: Groq's free tier caps at
   * ~1 msg/min and its node-fetch client ignores the egress proxy. */
  GROQ_API_KEY: envStr('GROQ_API_KEY', ''),
  GROQ_MODEL: envStr('GROQ_MODEL', 'qwen/qwen3.8-27b'),
  /** Where Kumwai's block memory lives on disk. */
  KUMWAI_MEMORY_DIR: envStr('KUMWAI_MEMORY_DIR', './memory'),
  /**
   * Cognee (Nov 25, 2026 — Seth's pick to replace Mastra/Mem0 as the
   * learning/memory layer). Cognee is Python-first: the TS client is a
   * thin client to a Python API server, NOT a native TS library.
   * COGNEE_URL is the base URL of that server, e.g.
   * http://127.0.0.1:8000 for a local dev server, or a Cognee Cloud
   * URL. UNSET by default — and that is deliberate: Cognee is NOT
   * co-resident on the 1GB live box (Python service + Postgres on a
   * 1GB Node box is marginal per the Nov 24 research). When unset,
   * the file + JSON recall in recall.js is the primary memory and
   * Cognee reports offline with the reason. See src/memory/cognee.js.
   */
  COGNEE_URL: envStr('COGNEE_URL', ''),
  /** Dataset name Cognee remembers into / recalls from. */
  COGNEE_DATASET: envStr('COGNEE_DATASET', 'kumwai-main'),
  /** Optional bearer token for a Cognee server that requires auth. */
  COGNEE_API_TOKEN: envStr('COGNEE_API_TOKEN', ''),
  /** The one user Kumwai is built for. */
  KUMWAI_USER_ID: envStr('KUMWAI_USER_ID', 'seth'),
  /** HTTP port. */
  PORT: Number(envStr('PORT', '4111')) || 4111,
};

export const hasModelKey = Boolean(env.OPENROUTER_API_KEY);
export const modelId = env.OPENROUTER_MODEL;

/** Qwen3-32b is a reasoning model: it spends ~140–200 tokens reasoning
 * before it answers, and those count toward the completion total — a cap
 * below ~200 returns no reply at all (seen live, Nov 22, 2026). */
export const MAX_OUTPUT_TOKENS = 1024;
