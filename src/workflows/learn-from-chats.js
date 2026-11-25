/**
 * Kumwai — learn-from-chats workflow (plain Node rebuild, Nov 24, 2026).
 *
 * Ported from the Mastra build's workflows/learn-from-chats.ts, as a
 * plain function (the core already runs extract → grade → record):
 *
 *   1. extract — WORKER. The agent's own model (OpenRouter) pulls the
 *      durable items out of the exchange. Strict prompt; most chat
 *      extracts to nothing, and that is correct. This step sees the
 *      transcript — and nothing after it does.
 *   2. grade — GRADER, separate context. The grader sees ONLY the
 *      worker's output plus the relevant MEMORY.md excerpts. Never the
 *      transcript, never the worker's reasoning.
 *   3. record — every graded item goes to the daily log; durable ones
 *      go to MEMORY.md too, unless already recorded there (keyword
 *      dedupe is the last gate before writing). What passed is frozen:
 *      a curated item is never rewritten, only skipped.
 *   4. log-outcome — a one-line summary in the daily log, so the loop
 *      and Seth can see what was learned.
 *
 * Every step writes to the run's trace (workspace/runs/<runId>.jsonl).
 *
 * Who runs it:
 * - The agent, through the learn-from-chats tool, after a substantive
 *   exchange. That is the automatic path — learning happens at the end
 *   of the chat, not when someone remembers to ask for it.
 * - Over HTTP (POST /api/workflows/learn-from-chats-workflow/start)
 *   with the exchange's messages — the seam a scheduled run uses later.
 *   No schedule is wired here; that is a separate, small step.
 *
 * This does not touch Mem0. Mem0 is gone in the rebuild; the JSON
 * recall store (recall.js) is the accelerator now.
 */
import { learnFromChats, extractLearnedItems, gradeLearnedItems, recordLearnedItems, storeDurableInRecall } from '../memory/learn-from-chats.js';
import { appendDailyLog } from '../memory/blocks.js';
import { newRunId, openRun, closeRun } from '../harness/progress.js';
import { startTrace, traceEvent } from '../harness/trace.js';
import { createRunRecord, setRunResult, setRunStatus } from './runs.js';

export const LEARN_WORKFLOW_ID = 'learn-from-chats-workflow';

/** The contract for a learning pass, stated before anything moves. */
const LEARN_CONTRACT = {
  goal: 'Learn the durable parts of one chat exchange into block memory.',
  inputs: ['the exchange messages'],
  output: 'daily-log entries for every item; MEMORY.md entries for durable, new items',
  doneWhen: [
    'every extracted item is in the daily log',
    'every durable, new item is in MEMORY.md',
    'no item already in MEMORY.md is written twice',
  ],
};

/** Start a learning run in the background. Returns { runId } immediately. */
export async function startLearnRun(input, { fetchImpl = fetch } = {}) {
  const runId = input.runId ?? newRunId('learn');
  createRunRecord(runId, LEARN_WORKFLOW_ID, input);
  runLearn(input, runId, { fetchImpl }).catch(err => {
    setRunStatus(runId, 'failed', { detail: err instanceof Error ? err.message : String(err) });
  });
  return { runId, workflowId: LEARN_WORKFLOW_ID };
}

async function runLearn(input, runId, { fetchImpl }) {
  const threadId = input.threadId ?? 'phone-chat';
  await openRun(runId, `Learn from ${threadId}`, LEARN_CONTRACT);
  await startTrace(runId, `Learn from ${threadId}`, LEARN_CONTRACT);
  await traceEvent(runId, 'context-loaded', {
    what: 'exchange messages',
    count: input.messages.length,
    threadId,
  });

  // extract (WORKER — sees the transcript)
  const { items, detail } = await extractLearnedItems(input.messages, { fetchImpl });
  await traceEvent(runId, 'model-called', {
    model: 'openrouter extraction',
    items: items.length,
    detail,
  });

  // grade (GRADER — separate context, never sees the transcript)
  const { graded, dropped, detail: gradeDetail } = await gradeLearnedItems(items, { fetchImpl });
  await traceEvent(runId, 'check', {
    check: 'grade-learned-items',
    passed: true,
    expected: 'only durable, not-already-recorded items survive',
    saw: `${graded.length} kept, ${dropped} dropped`,
  });

  // record
  const recorded = await recordLearnedItems(graded);
  // recall store — the same step the learnFromChats pipeline runs.
  // Without this, the fact is in MEMORY.md but invisible to recall.
  const recallNote = await storeDurableInRecall(graded, { fetchImpl });
  await traceEvent(runId, 'node-passed', {
    node: 'record',
    logged: recorded.logged,
    curated: recorded.curated,
    skipped: recorded.skipped,
    recallNote: recallNote || undefined,
  });

  // log-outcome
  const summary =
    `Learning pass on thread ${threadId}: ${detail} ${gradeDetail} ` +
    `Logged ${recorded.logged}, curated ${recorded.curated} to MEMORY.md, ` +
    `skipped ${recorded.skipped + dropped} already known.${recallNote}`;
  await appendDailyLog(summary);
  await traceEvent(runId, 'run-stopped', { where: 'log-outcome', why: 'done' });
  await closeRun(runId, 'done', summary);
  const result = {
    extracted: items.length + dropped,
    graded: graded.length,
    ...recorded,
    skipped: recorded.skipped + dropped,
    detail: summary,
  };
  setRunResult(runId, result, summary);
  setRunStatus(runId, 'success');
  return result;
}

// Re-exported so the tool and the workflow stay one learning path.
export { learnFromChats };
