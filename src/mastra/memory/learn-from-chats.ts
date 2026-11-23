/**
 * Kumwai — learn-from-chats core (the automatic learning layer).
 *
 * What this is: after a conversation, pull the durable parts out of it
 * and write them into the block memory — the source of truth. A fact, a
 * preference, a decision, a commitment, a correction: if it should last,
 * it lands in the daily log, and the durable ones land in MEMORY.md too.
 *
 * Why this exists alongside Mem0 (mem0-learning.ts): Mem0 is the
 * semantic-recall accelerator, and it only runs when the agent remembers
 * to call it — and its extraction is wired to Groq, which fails in this
 * VM (node-fetch ignores the egress proxy) and is capped at ~1 msg/min
 * on the free tier. This layer extracts with the agent's own model
 * (OpenRouter, global fetch via undici — honours the proxy, so it works
 * here and on the server) and writes straight to the blocks. Mem0 stays
 * as the recall accelerator; it is not touched by this build.
 *
 * Rules:
 * - Extraction is strict: only durable items come out. Most chat is not
 *   durable, and the default is to record nothing rather than guess.
 * - Dedupe before writing: an item already in the blocks (keyword hit
 *   with score >= 4) is skipped, never written twice to the curated file.
 * - The daily log always gets what was learned — it is history, and
 *   history may repeat. The curated file gets only new, durable items.
 * - No key, no extraction: the turn is still logged, and the detail says
 *   so plainly. Learning degrades to logging, never to silence.
 * - This writes to Kumwai's OWN memory. That is internal work — it needs
 *   no permit, the same as reading memory. It never touches anyone else's
 *   records, and it never sends anything anywhere.
 */
import { env } from '../config.js';
import { appendDailyLog, readBlock, recordCuratedFact } from './blocks.js';

export interface ChatMessage {
  role: string;
  content: string;
}

export interface LearnedItem {
  /** Self-contained, plain words, with date context when given. */
  text: string;
  /** True only for a fact, preference, decision, commitment, or correction. */
  durable: boolean;
  /** Curated-file section when durable: Facts, Preferences, Decisions, Commitments, Corrections. */
  section: string;
}

const EXTRACTION_PROMPT = `You extract durable memories from a conversation. Return ONLY a JSON object, no prose, no markdown fences.

Rules:
- Extract ONLY what should last: a fact, a preference, a decision, a commitment, or a correction. Most chat is not durable — when in doubt, extract nothing.
- Each item is one self-contained sentence in plain words, with the date in it when the conversation gives one.
- durable is true ONLY for a fact, preference, decision, commitment, or correction. Small talk, questions, and anything uncertain are durable=false and usually not worth extracting at all.
- section is one of: Facts, Preferences, Decisions, Commitments, Corrections.
- Never invent. Never guess a name, number, or date. If the conversation does not state it, it is not an item.
- Never extract anything about the assistant itself unless it is a durable rule the user set for it.

Output shape, exactly:
{"items": [{"text": "...", "durable": true, "section": "Facts"}]}

An empty result is {"items": []}.`;

/**
 * POST to OpenRouter with a fresh connection each time. The VM's egress
 * proxy closes pooled connections, so a reused one dies with "fetch
 * failed" — `Connection: close` stops the reuse, and one retry covers
 * a transient drop. The call only generates text, so a retry is safe.
 */
async function postOpenRouter(body: unknown): Promise<Response> {
  const init: RequestInit = {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
      'X-Title': 'Kumwai learning layer',
      Connection: 'close',
    },
    body: JSON.stringify(body),
  };
  try {
    return await fetch('https://openrouter.ai/api/v1/chat/completions', init);
  } catch {
    return await fetch('https://openrouter.ai/api/v1/chat/completions', init);
  }
}

function transcriptOf(messages: ChatMessage[]): string {
  return messages.map(m => `${m.role}: ${m.content}`).join('\n');
}

/** Pull the JSON object out of a model reply, fences and prose tolerated. */
function parseItems(raw: string): LearnedItem[] {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return [];
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1)) as { items?: unknown };
    if (!Array.isArray(parsed.items)) return [];
    return parsed.items
      .filter(
        (i): i is LearnedItem =>
          typeof i === 'object' &&
          i !== null &&
          typeof (i as LearnedItem).text === 'string' &&
          (i as LearnedItem).text.trim().length > 0,
      )
      .map(i => ({
        text: i.text.trim(),
        durable: i.durable === true,
        section: typeof i.section === 'string' && i.section.trim() ? i.section.trim() : 'Facts',
      }));
  } catch {
    return [];
  }
}

/**
 * Extract durable items from a conversation with the agent's own model
 * (OpenRouter). Returns the items plus a plain-words detail line.
 */
export async function extractLearnedItems(
  messages: ChatMessage[],
): Promise<{ items: LearnedItem[]; detail: string }> {
  if (messages.length === 0) return { items: [], detail: 'No messages — nothing to learn from.' };
  if (!env.OPENROUTER_API_KEY) {
    return {
      items: [],
      detail: 'No OpenRouter key — nothing extracted. Turn kept in the log only.',
    };
  }
  try {
    const res = await postOpenRouter({
      model: env.OPENROUTER_MODEL,
      messages: [
        { role: 'system', content: EXTRACTION_PROMPT },
        { role: 'user', content: transcriptOf(messages) },
      ],
      // Qwen3-32b is a reasoning model: it spends ~140-200 tokens
      // reasoning before it answers, and those count toward the total.
      // A cap below ~200 returns no reply at all.
      max_tokens: 1024,
      temperature: 0,
    });
    if (!res.ok) {
      return { items: [], detail: `OpenRouter returned ${res.status} — nothing extracted.` };
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content ?? '';
    const items = parseItems(content);
    return {
      items,
      detail: `Extracted ${items.length} item${items.length === 1 ? '' : 's'} from ${messages.length} messages.`,
    };
  } catch (err) {
    return {
      items: [],
      detail: `Extraction failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Is this text already in the curated file? Term-overlap check against
 * MEMORY.md only — never against the daily log, which is history: an
 * item logged yesterday is not the same as a fact curated for good.
 * Bar is relative, so short facts still dedupe: most of a short fact's
 * terms, or 60% of a long one's. (A fixed bar of 3+ can never fire on a
 * two-term fact like a birthday — the bar must scale with the item.)
 */
async function isAlreadyCurated(text: string): Promise<boolean> {
  const curated = await readBlock('MEMORY.md');
  if (!curated) return false;
  const terms = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(t => t.length > 2);
  if (terms.length === 0) return false;
  const hay = curated.content.toLowerCase();
  let score = 0;
  for (const term of terms) if (hay.includes(term)) score += 1;
  return score >= Math.max(2, Math.ceil(terms.length * 0.6));
}

/**
 * Record learned items in the blocks. Every item goes to the daily log;
 * durable ones also go to MEMORY.md when not already recorded there.
 * Returns what was written and what was skipped as already known.
 */
export async function recordLearnedItems(items: LearnedItem[]): Promise<{
  logged: number;
  curated: number;
  skipped: number;
}> {
  // Decide what is already known BEFORE writing anything: the daily log
  // is written in this same pass, so checking after would match the item
  // against itself.
  const known: boolean[] = [];
  for (const item of items) {
    known.push(item.durable ? await isAlreadyCurated(item.text) : false);
  }
  let logged = 0;
  let curated = 0;
  let skipped = 0;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    await appendDailyLog(`Learned from chat — ${item.text}`);
    logged += 1;
    if (!item.durable) continue;
    if (known[i]) {
      skipped += 1;
      continue;
    }
    await recordCuratedFact(item.section, item.text);
    curated += 1;
  }
  return { logged, curated, skipped };
}

/**
 * One call for the whole pass: extract from the messages, record what
 * lasts, and leave a one-line summary in the daily log. This is the
 * function the workflow and the tool both run.
 */
export async function learnFromChats(messages: ChatMessage[]): Promise<{
  extracted: number;
  logged: number;
  curated: number;
  skipped: number;
  detail: string;
}> {
  const { items, detail } = await extractLearnedItems(messages);
  const recorded = await recordLearnedItems(items);
  const detailLine = detail.endsWith('.') ? detail : `${detail}.`;
  const summary =
    `Learning pass: ${detailLine} ` +
    `Logged ${recorded.logged}, curated ${recorded.curated} to MEMORY.md, ` +
    `skipped ${recorded.skipped} already known.`;
  await appendDailyLog(summary);
  return { extracted: items.length, ...recorded, detail: summary };
}
