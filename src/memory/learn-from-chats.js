/**
 * Kumwai — learn-from-chats core (plain Node rebuild, Nov 24, 2026).
 *
 * Ported from the Mastra build's memory/learn-from-chats.ts, behaviour
 * unchanged, plus one new step: durable items are also stored in the
 * JSON recall store (recall.js) so semantic recall can find them.
 *
 * What this is: after a conversation, pull the durable parts out of it
 * and write them into the block memory — the source of truth. A fact, a
 * preference, a decision, a commitment, a correction: if it should last,
 * it lands in the daily log, and the durable ones land in MEMORY.md too.
 *
 * Rules (unchanged from the Mastra build):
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
 *
 * Extraction uses the agent's own model (OpenRouter, global fetch via
 * undici — honours the proxy, so it works in the VM and on the server).
 * Groq is NOT used here: its node-fetch client ignores the egress proxy
 * and its free tier caps at ~1 msg/min.
 */
import { env } from '../config.js';
import { appendDailyLog, readBlock, recordCuratedFact, searchBlocks } from './blocks.js';
import { storeLearned } from './recall.js';
import { withRetryCap } from '../harness/retry.js';
import { chatCompletion } from '../model.js';

const EXTRACTION_PROMPT = `You extract durable memories from a conversation. Return ONLY a JSON object, no prose, no markdown fences.

Rules:
- Extract ONLY what should last: a fact, a preference, a decision, a commitment, or a correction. Most chat is not durable — when in doubt, extract nothing.
- Each item is one self-contained sentence in plain words, with the date in it when the conversation gives one.
- durable is true ONLY for a fact, a preference, a decision, a commitment, or a correction. Small talk, questions, and anything uncertain are durable=false and usually not worth extracting at all.
- section is one of: Facts, Preferences, Decisions, Commitments, Corrections.
- Never invent. Never guess a name, number, or date. If the conversation does not state it, it is not an item.
- Never extract anything about the assistant itself unless it is a durable rule the user set for it.

Output shape, exactly:
{"items": [{"text": "...", "durable": true, "section": "Facts"}]}

An empty result is {"items": []}.`;

function transcriptOf(messages) {
  return messages.map(m => `${m.role}: ${m.content}`).join('\n');
}

/** Pull the JSON object out of a model reply, fences and prose tolerated. */
function parseItems(raw) {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return [];
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1));
    if (!Array.isArray(parsed.items)) return [];
    return parsed.items
      .filter(
        i =>
          typeof i === 'object' &&
          i !== null &&
          typeof i.text === 'string' &&
          i.text.trim().length > 0,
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
 *
 * Retry cap: a failed extraction retries at most 3 times, and the same
 * failure twice in a row escalates instead of looping. An empty
 * extraction is a valid result — most chat is not durable — so only
 * transport / HTTP failures retry, never an empty list.
 */
export async function extractLearnedItems(messages, { fetchImpl = fetch } = {}) {
  if (messages.length === 0) return { items: [], detail: 'No messages — nothing to learn from.' };
  if (!env.OPENROUTER_API_KEY) {
    return {
      items: [],
      detail: 'No OpenRouter key — nothing extracted. Turn kept in the log only.',
    };
  }
  const run = await withRetryCap(
    async () => {
      // Qwen3-32b is a reasoning model: it spends ~140-200 tokens
      // reasoning before it answers, and those count toward the total.
      // A cap below ~200 returns no reply at all.
      const res = await chatCompletion(
        [
          { role: 'system', content: EXTRACTION_PROMPT },
          { role: 'user', content: transcriptOf(messages) },
        ],
        { maxTokens: 1024, temperature: 0, fetchImpl },
      );
      const items = parseItems(res.text);
      return {
        ok: true,
        items,
        detail: `Extracted ${items.length} item${items.length === 1 ? '' : 's'} from ${messages.length} messages.`,
      };
    },
    {
      maxAttempts: 3,
      isSuccess: r => r.ok,
      sameResultKey: r => (r.ok ? 'ok' : r.detail),
    },
  );
  if (run.outcome === 'ok' && run.result.ok) {
    return { items: run.result.items, detail: run.result.detail };
  }
  if (run.outcome === 'escalated') {
    return {
      items: [],
      detail: `Extraction escalated to Seth: ${run.reason}`,
    };
  }
  const failedDetail =
    run.outcome === 'failed' && run.result && !run.result.ok
      ? run.result.detail
      : (run.reason ?? 'Extraction failed.');
  return { items: [], detail: `${failedDetail} — nothing extracted.` };
}

/**
 * Is this text already in the curated file? Term-overlap check against
 * MEMORY.md only — never against the daily log, which is history: an
 * item logged yesterday is not the same as a fact curated for good.
 * Bar is relative, so short facts still dedupe: most of a short fact's
 * terms, or 60% of a long one's. (A fixed bar of 3+ can never fire on a
 * two-term fact like a birthday — the bar must scale with the item.)
 */
async function isAlreadyCurated(text) {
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
 * Deterministic exact-match dedupe. This runs BEFORE any model-judged
 * dedupe: if the item is already in MEMORY.md word for word (after
 * normalising case, punctuation, and spacing), it is a duplicate by
 * definition — no model needs to judge it, and no model call is spent
 * asking. A line counts as a match when it equals the item, or when one
 * contains the other and the shorter is at least 60% of the longer (the
 * curated line is usually the fuller fact).
 */
function normalizeForDedupe(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function isExactDuplicate(text) {
  const curated = await readBlock('MEMORY.md');
  if (!curated) return false;
  const needle = normalizeForDedupe(text);
  if (!needle) return false;
  for (const line of curated.content.split('\n')) {
    const hay = normalizeForDedupe(line);
    if (!hay) continue;
    if (hay === needle) return true;
    const shorter = Math.min(hay.length, needle.length);
    const longer = Math.max(hay.length, needle.length);
    if (shorter / longer >= 0.6 && (hay.includes(needle) || needle.includes(hay))) return true;
  }
  return false;
}

const GRADER_PROMPT = `You grade candidate memories for a personal memory file. Return ONLY a JSON object, no prose, no markdown fences.

You see ONLY the candidate items and the excerpts of what is already recorded — never the conversation they came from. That separation is the point: you judge the items on their own words, not on how they were said.

Rules:
- keep is true ONLY when the item is durable (a fact, preference, decision, commitment, or correction) AND not already recorded in the excerpts.
- If an excerpt already says the same thing, keep is false and reason says "already recorded".
- If the item is small talk, a question, or uncertain, keep is false and reason says why.
- durable mirrors the item's own durable flag unless the excerpts or the words prove otherwise.
- section is one of: Facts, Preferences, Decisions, Commitments, Corrections.

Output shape, exactly:
{"verdicts": [{"n": 1, "keep": true, "durable": true, "section": "Facts", "reason": "..."}]}

An empty result is {"verdicts": []}.`;

/**
 * The grader. The worker extracts; the grader checks — and the two
 * never share a context. The grader sees ONLY the candidate item texts
 * plus the relevant MEMORY.md excerpts (keyword search, no model
 * involved in fetching them). It never sees the conversation transcript,
 * the worker's reasoning, or the extraction prompt. The same model must
 * not write and grade in one context: here it writes in one call and
 * grades in a separate call with a separate context, which is what makes
 * the check honest.
 *
 * Deterministic exact-match dedupe runs first, inside this step, so
 * the model is never asked about an item that is already recorded
 * word for word. When there is no key, or the grader call fails, the
 * items pass through ungraded (the old behaviour) and the detail says
 * so plainly — grading degrades to the worker's judgement, never to
 * silence, and never to dropping items on a failed call.
 */
export async function gradeLearnedItems(items, { fetchImpl = fetch } = {}) {
  if (items.length === 0) return { graded: [], dropped: 0, detail: 'Nothing to grade.' };

  // Deterministic gate first: exact duplicates never reach the model.
  const candidates = [];
  let exactDropped = 0;
  for (const item of items) {
    if (item.durable && (await isExactDuplicate(item.text))) {
      exactDropped += 1;
    } else {
      candidates.push(item);
    }
  }
  if (candidates.length === 0) {
    return {
      graded: [],
      dropped: items.length,
      detail: `Grader dropped ${items.length} item(s) — all already recorded (exact match).`,
    };
  }
  if (!env.OPENROUTER_API_KEY) {
    return {
      graded: candidates,
      dropped: exactDropped,
      detail: `No OpenRouter key — grader skipped, ${candidates.length} item(s) passed through ungraded (${exactDropped} exact duplicate(s) dropped).`,
    };
  }

  // The grader's context: item texts + what is already recorded. Nothing else.
  const contextLines = [];
  for (let i = 0; i < candidates.length; i++) {
    const item = candidates[i];
    const hits = await searchBlocks(item.text, 3);
    const excerpts = hits.map(h => `[${h.block.path}] ${h.excerpt}`).join('\n');
    contextLines.push(`Item ${i + 1}: ${item.text}\nAlready recorded (excerpts):\n${excerpts || '(nothing found)'}`);
  }
  try {
    const gradeCall = await withRetryCap(
      () =>
        chatCompletion(
          [
            { role: 'system', content: GRADER_PROMPT },
            { role: 'user', content: contextLines.join('\n\n') },
          ],
          { maxTokens: 1024, temperature: 0, fetchImpl },
        ),
      {
        maxAttempts: 3,
        isSuccess: r => typeof r.text === 'string',
        sameResultKey: r => `len:${(r.text ?? '').length}`,
      },
    );
    if (gradeCall.outcome !== 'ok') {
      return {
        graded: candidates,
        dropped: exactDropped,
        detail: `Grader call ${gradeCall.outcome} (${gradeCall.reason}) — ${candidates.length} item(s) passed through ungraded (${exactDropped} exact duplicate(s) dropped).`,
      };
    }
    const content = gradeCall.result.text ?? '';
    const start = content.indexOf('{');
    const end = content.lastIndexOf('}');
    if (start === -1 || end === -1 || end <= start) {
      return {
        graded: candidates,
        dropped: exactDropped,
        detail: `Grader reply was not parseable — ${candidates.length} item(s) passed through ungraded (${exactDropped} exact duplicate(s) dropped).`,
      };
    }
    let verdicts = [];
    try {
      const parsed = JSON.parse(content.slice(start, end + 1));
      if (Array.isArray(parsed.verdicts)) verdicts = parsed.verdicts;
    } catch {
      verdicts = [];
    }
    const byNumber = new Map();
    for (const v of verdicts) {
      if (typeof v.n === 'number') byNumber.set(v.n, v);
    }
    const graded = [];
    let dropped = exactDropped;
    for (let i = 0; i < candidates.length; i++) {
      const verdict = byNumber.get(i + 1);
      if (!verdict) {
        // No verdict for this item: keep it (the worker's judgement
        // stands) rather than dropping on a grader omission.
        graded.push(candidates[i]);
        continue;
      }
      if (verdict.keep !== true) {
        dropped += 1;
        continue;
      }
      graded.push({
        text: candidates[i].text,
        durable: verdict.durable === true,
        section:
          typeof verdict.section === 'string' && verdict.section.trim()
            ? verdict.section.trim()
            : candidates[i].section,
      });
    }
    return {
      graded,
      dropped,
      detail: `Grader kept ${graded.length}, dropped ${dropped} (${exactDropped} exact duplicate(s)).`,
    };
  } catch (err) {
    return {
      graded: candidates,
      dropped: exactDropped,
      detail: `Grader failed (${err instanceof Error ? err.message : String(err)}) — ${candidates.length} item(s) passed through ungraded (${exactDropped} exact duplicate(s) dropped).`,
    };
  }
}

/**
 * Record learned items in the blocks. Every item goes to the daily log;
 * durable ones also go to MEMORY.md when not already recorded there.
 * Returns what was written and what was skipped as already known.
 */
export async function recordLearnedItems(items) {
  // Decide what is already known BEFORE writing anything: the daily log
  // is written in this same pass, so checking after would match the item
  // against itself. Exact-match dedupe runs first (deterministic), then
  // the keyword check as the last gate before writing. Items are also
  // deduped against each other inside this batch — two copies of the
  // same fact in one extraction write once.
  const known = [];
  const seenInBatch = new Set();
  for (const item of items) {
    const norm = normalizeForDedupe(item.text);
    if (item.durable && norm && seenInBatch.has(norm)) {
      known.push(true);
      continue;
    }
    seenInBatch.add(norm);
    if (!item.durable) {
      known.push(false);
      continue;
    }
    if (await isExactDuplicate(item.text)) {
      known.push(true);
      continue;
    }
    known.push(await isAlreadyCurated(item.text));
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
 * Store durable items in the JSON recall store so semantic recall can
 * find them later. Shared by the learnFromChats pipeline AND the
 * learn-from-chats workflow — both paths must land the embedding, or
 * the fact is in MEMORY.md but invisible to recall.
 *
 * If the store fails, the failure is written LOUDLY to the daily log
 * and returned in the note — the fact is already safe in MEMORY.md,
 * and the failure is never silent.
 */
export async function storeDurableInRecall(items, { fetchImpl = fetch } = {}) {
  let note = '';
  if (!env.OPENROUTER_API_KEY) return note;
  for (const item of items) {
    if (!item.durable) continue;
    try {
      await storeLearned(item.text, { fetchImpl });
    } catch (err) {
      const msg = `RECALL STORE FAILURE — fact is in MEMORY.md but its embedding did not land: "${item.text}" — ${err instanceof Error ? err.message : String(err)}`;
      await appendDailyLog(msg);
      note += ` ${msg}`;
    }
  }
  return note;
}

/**
 * One call for the whole pass: extract from the messages, grade what
 * came out in a separate context, record what lasts, and leave a
 * one-line summary in the daily log. Pipeline: worker extracts, grader
 * checks (separate context — it never sees the transcript), recorder
 * writes. A curated item is never rewritten: exact-match dedupe runs in
 * the grader and again in the recorder, so what passed stays frozen.
 *
 * NEW in the rebuild: durable items are also stored in the JSON recall
 * store, so semantic recall can find them later. If that store fails,
 * the failure is written LOUDLY to the daily log and named in the
 * returned detail — the fact is already safe in MEMORY.md, and the
 * failure is never silent.
 */
export async function learnFromChats(messages, { fetchImpl = fetch } = {}) {
  const { items, detail } = await extractLearnedItems(messages, { fetchImpl });
  const { graded, dropped, detail: gradeDetail } = await gradeLearnedItems(items, { fetchImpl });
  const recorded = await recordLearnedItems(graded);
  const recallNote = await storeDurableInRecall(graded, { fetchImpl });
  const detailLine = detail.endsWith('.') ? detail : `${detail}.`;
  const summary =
    `Learning pass: ${detailLine} ${gradeDetail} ` +
    `Logged ${recorded.logged}, curated ${recorded.curated} to MEMORY.md, ` +
    `skipped ${recorded.skipped + dropped} already known.${recallNote}`;
  await appendDailyLog(summary);
  return { extracted: items.length, graded: graded.length, ...recorded, skipped: recorded.skipped + dropped, detail: summary };
}
