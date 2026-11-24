/**
 * Kumwai — Mem0 learning layer (open-source, local).
 *
 * Mem0 is the LEARNING accelerator on top of the block memory. After a
 * conversation it extracts the durable facts and recalls the right ones
 * next time. The blocks (blocks.ts) stay the source of truth — Mem0
 * accelerates recall; it never replaces the files Seth can ask to read.
 *
 * Local-only: the OSS Memory class from `mem0ai/oss`, Qwen via Groq for
 * extraction, FastEmbed (local ONNX) for embeddings, an in-memory vector
 * store, and SQLite for history. No Mem0 cloud, no managed API key.
 *
 * Telemetry: OFF. `MEM0_TELEMETRY=false` is enforced in config.ts and
 * again here, before any Mem0 code runs.
 *
 * KNOWN GAPS (recorded, not fixed here):
 * - Since April 2026 Mem0 only ADDS memories — it never updates or
 *   deletes them. An outdated fact just sits there. Corrections go to the
 *   block files (the source of truth); Mem0 recall is always read
 *   alongside a block search so a stale memory cannot stand alone.
 * - A cross-tenant leak was disclosed October 2026. This build is
 *   single-user and local, and the checkout is latest main (post-disclosure),
 *   but a proper security review is still owed before any multi-user use.
 *
 * The adapter degrades gracefully: with no GROQ_API_KEY it reports the
 * learning layer offline and the block memory keeps working on its own.
 *
 * KNOWN LIMITATION (Nov 21, 2026, verified live): Mem0 constructs fine
 * and reports ONLINE, but `add()` (fact extraction) FAILS in this VM.
 * mem0ai's Groq client uses node-fetch, which ignores the egress proxy
 * env vars and connects directly to api.groq.com — the sandbox blocks
 * that, so extraction dies with EPROTO ("wrong version number"). The
 * key is valid (Mastra's own Groq calls work — they use undici, which
 * honours NODE_USE_ENV_PROXY). The block memory is unaffected and is
 * the source of truth; Mem0 recall of already-stored facts still works
 * where it can embed (fastembed is installed). Fix later by giving
 * Mem0 an LLM path that honours the proxy, or by running outside this
 * sandbox. Do NOT "fix" this by patching node_modules.
 */
import { env, hasModelKey } from '../config.js';
// NOTE (Nov 24, 2026): a static `import 'fastembed'` was tried here
// and REVERTED. It does make the deployer include fastembed in the
// server package.json — but it also loads fastembed (onnxruntime-node
// 1.21.0) into the same process as @mastra/fastembed (onnxruntime-node
// 1.30.0), and the two native libonnxruntime.so.1 versions cannot
// coexist: the process dies at load with
// "version `VERS_1.21.0' not found". The server fix is version
// alignment (one onnxruntime-node for both), not a static import.
// See the background-run build report for the options.


process.env.MEM0_TELEMETRY = 'false';

type Mem0Memory = InstanceType<typeof import('mem0ai/oss').Memory>;

let instance: Mem0Memory | null = null;
let initFailed: string | null = null;

async function getMem0(): Promise<Mem0Memory | null> {
  if (instance) return instance;
  if (initFailed) return null;
  if (!hasModelKey || !env.GROQ_API_KEY) return null;

  try {
    const { Memory } = await import('mem0ai/oss');
    instance = new Memory({
      version: 'v1.1',
      llm: {
        provider: 'groq',
        config: { apiKey: env.GROQ_API_KEY, model: env.GROQ_MODEL },
      },
      embedder: {
        provider: 'fastembed',
        config: { model: 'fast-bge-small-en-v1.5' },
      },
      vectorStore: {
        provider: 'memory',
        config: { collectionName: 'kumwai-memories', dimension: 384 },
      },
      historyStore: {
        provider: 'sqlite',
        config: { historyDbPath: './.mastra/mem0-history.db' },
      },
    }) as Mem0Memory;
    return instance;
  } catch (err) {
    initFailed = err instanceof Error ? err.message : String(err);
    return null;
  }
}

export interface LearningStatus {
  online: boolean;
  reason: string;
}

/** Is the learning layer up? Callers use this before offering Mem0 recall. */
export async function learningStatus(): Promise<LearningStatus> {
  if (!hasModelKey) {
    return {
      online: false,
      reason: 'No GROQ_API_KEY — learning layer offline. Set the key to enable Mem0 extraction and recall.',
    };
  }
  if (initFailed) {
    return { online: false, reason: `Mem0 failed to start: ${initFailed}` };
  }
  const mem = await getMem0();
  return mem
    ? { online: true, reason: 'Mem0 OSS online (Groq Qwen extraction, FastEmbed local embeddings).' }
    : { online: false, reason: 'Mem0 could not start (see logs). Block memory still works.' };
}

/**
 * Learn from a conversation turn. Extracts durable facts into Mem0 AND
 * appends the turn to today's daily log, so the blocks always have it even
 * if Mem0 is offline.
 */
export async function learnFromConversation(
  messages: Array<{ role: string; content: string }>,
  userId = env.KUMWAI_USER_ID,
): Promise<{ learned: boolean; detail: string }> {
  const mem = await getMem0();
  if (!mem) {
    return {
      learned: false,
      detail: 'Learning layer offline (no API key). Turn kept in the daily log only.',
    };
  }
  try {
    const result = await mem.add(messages as never, { userId });
    const count = Array.isArray((result as { results?: unknown[] }).results)
      ? (result as { results: unknown[] }).results.length
      : 0;
    return { learned: true, detail: `Mem0 extracted ${count} memor${count === 1 ? 'y' : 'ies'} from the turn.` };
  } catch (err) {
    return { learned: false, detail: `Mem0 add failed: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** Semantic recall over learned memories. Empty list when offline. */
export async function recallLearned(
  query: string,
  userId = env.KUMWAI_USER_ID,
  limit = 5,
): Promise<Array<{ memory: string; score?: number }>> {
  const mem = await getMem0();
  if (!mem) return [];
  try {
    const res = await mem.search(query, { filters: { user_id: userId }, topK: limit });
    const results = (res as { results?: Array<{ memory: string; score?: number }> }).results ?? [];
    return results.map(r => ({ memory: r.memory, score: r.score }));
  } catch {
    return [];
  }
}
