/**
 * Kumwai — learn-from-chats workflow.
 *
 * The automatic learning layer, as a workflow — rebuilt Nov 24, 2026
 * on the harness / loop / graph pattern:
 *
 *   1. extract — WORKER. The agent's own model (OpenRouter) pulls the
 *      durable items out of the exchange: facts, preferences,
 *      decisions, commitments, corrections. Strict prompt; most chat
 *      extracts to nothing, and that is correct. This step sees the
 *      transcript — and nothing after it does.
 *   2. grade — GRADER, separate context. The same model must not write
 *      and grade in one context: the grader sees ONLY the worker's
 *      output (the candidate item texts) plus the relevant MEMORY.md
 *      excerpts. Never the transcript, never the worker's reasoning.
 *      Deterministic exact-match dedupe runs first, inside the grader,
 *      so already-recorded items never reach the model at all.
 *   3. record — every graded item goes to the daily log; durable ones
 *      go to MEMORY.md too, unless already recorded there (keyword
 *      dedupe is the last gate before writing). What passed is frozen:
 *      a curated item is never rewritten, only skipped.
 *   4. log-outcome — a one-line summary in the daily log, so the loop
 *      and Seth can see what was learned.
 *
 * Every step writes to the run's trace (workspace/runs/<runId>.jsonl):
 * what was loaded, what ran, where it stopped. The run id threads
 * through the steps; when the caller does not supply one, the extract
 * step mints it.
 *
 * Who runs it:
 * - The agent, through the learn-from-chats tool, after a substantive
 *   exchange. That is the automatic path — learning happens at the end
 *   of the chat, not when someone remembers to ask for it.
 * - Anyone with access to the Mastra server can also start it over HTTP
 *   (POST /api/workflows/learn-from-chats-workflow/start) with the
 *   exchange's messages — that is the seam a scheduled run uses later.
 *   No schedule is wired here; that is a separate, small step.
 *
 * This does not touch Mem0. Mem0 stays the semantic-recall accelerator;
 * it works on the server today and nothing here changes it. This layer
 * writes to the blocks, which is where learning becomes permanent.
 */
import { createStep, createWorkflow } from '@mastra/core/workflows';
import { z } from 'zod';
import { learnFromChats, type LearnedItem } from '../memory/learn-from-chats.js';
import { newRunId, openRun, closeRun } from '../harness/progress.js';
import { startTrace, traceEvent } from '../harness/trace.js';
import type { TaskContract } from '../harness/contract.js';

const messageSchema = z.object({
  role: z.string(),
  content: z.string(),
});

const learnInput = z.object({
  threadId: z.string().default('phone-chat').describe('The thread the exchange came from.'),
  resourceId: z.string().default('seth').describe('Whose thread it is.'),
  messages: z
    .array(messageSchema)
    .min(1)
    .describe('The exchange to learn from, as role/content pairs.'),
  runId: z.string().optional().describe('Trace/progress run id. Minted when omitted.'),
});

const itemSchema = z.object({ text: z.string(), durable: z.boolean(), section: z.string() });

/** The contract for a learning pass, stated before anything moves. */
const LEARN_CONTRACT: TaskContract = {
  goal: 'Learn the durable parts of one chat exchange into block memory.',
  inputs: ['the exchange messages'],
  output: 'daily-log entries for every item; MEMORY.md entries for durable, new items',
  doneWhen: [
    'every extracted item is in the daily log',
    'every durable, new item is in MEMORY.md',
    'no item already in MEMORY.md is written twice',
  ],
};

const extractStep = createStep({
  id: 'extract',
  description: 'WORKER: pull the durable items out of the exchange with the agent\'s own model. Sees the transcript.',
  inputSchema: learnInput,
  outputSchema: z.object({
    threadId: z.string(),
    resourceId: z.string(),
    runId: z.string(),
    items: z.array(itemSchema),
    detail: z.string(),
  }),
  execute: async ({ inputData }) => {
    const runId = inputData.runId ?? newRunId('learn');
    await openRun(runId, `Learn from ${inputData.threadId}`, LEARN_CONTRACT);
    await startTrace(runId, `Learn from ${inputData.threadId}`, LEARN_CONTRACT);
    await traceEvent(runId, 'context-loaded', {
      what: 'exchange messages',
      count: inputData.messages.length,
      threadId: inputData.threadId,
    });
    const { extractLearnedItems } = await import('../memory/learn-from-chats.js');
    const { items, detail } = await extractLearnedItems(inputData.messages);
    await traceEvent(runId, 'model-called', {
      model: 'openrouter extraction',
      items: items.length,
      detail,
    });
    return {
      threadId: inputData.threadId,
      resourceId: inputData.resourceId,
      runId,
      items: items as LearnedItem[],
      detail,
    };
  },
});

const gradeStep = createStep({
  id: 'grade',
  description: 'GRADER, separate context: checks the worker\'s items against MEMORY.md. Sees only item texts + recorded excerpts — never the transcript or the worker\'s reasoning.',
  inputSchema: z.object({
    threadId: z.string(),
    resourceId: z.string(),
    runId: z.string(),
    items: z.array(itemSchema),
    detail: z.string(),
  }),
  outputSchema: z.object({
    threadId: z.string(),
    resourceId: z.string(),
    runId: z.string(),
    items: z.array(itemSchema),
    graded: z.number(),
    dropped: z.number(),
    detail: z.string(),
  }),
  execute: async ({ inputData }) => {
    const { gradeLearnedItems } = await import('../memory/learn-from-chats.js');
    const { graded, dropped, detail } = await gradeLearnedItems(inputData.items as LearnedItem[]);
    await traceEvent(inputData.runId, 'check', {
      check: 'grade-learned-items',
      passed: true,
      expected: 'only durable, not-already-recorded items survive',
      saw: `${graded.length} kept, ${dropped} dropped`,
    });
    return {
      threadId: inputData.threadId,
      resourceId: inputData.resourceId,
      runId: inputData.runId,
      items: graded,
      graded: graded.length,
      dropped,
      detail: `${inputData.detail} ${detail}`,
    };
  },
});

const recordStep = createStep({
  id: 'record',
  description: 'Write what lasts to the blocks: daily log always, MEMORY.md when durable and new. Already-curated items are skipped, never rewritten — what passed is frozen.',
  inputSchema: z.object({
    threadId: z.string(),
    resourceId: z.string(),
    runId: z.string(),
    items: z.array(itemSchema),
    graded: z.number(),
    dropped: z.number(),
    detail: z.string(),
  }),
  outputSchema: z.object({
    threadId: z.string(),
    resourceId: z.string(),
    runId: z.string(),
    extracted: z.number(),
    graded: z.number(),
    logged: z.number(),
    curated: z.number(),
    skipped: z.number(),
    detail: z.string(),
  }),
  execute: async ({ inputData }) => {
    const { recordLearnedItems } = await import('../memory/learn-from-chats.js');
    const recorded = await recordLearnedItems(inputData.items as LearnedItem[]);
    await traceEvent(inputData.runId, 'node-passed', {
      node: 'record',
      logged: recorded.logged,
      curated: recorded.curated,
      skipped: recorded.skipped,
    });
    return {
      threadId: inputData.threadId,
      resourceId: inputData.resourceId,
      runId: inputData.runId,
      extracted: inputData.items.length + inputData.dropped,
      graded: inputData.graded,
      ...recorded,
      detail: inputData.detail,
    };
  },
});

const logOutcomeStep = createStep({
  id: 'log-outcome',
  description: 'Leave a one-line summary in the daily log so the learning is visible.',
  inputSchema: z.object({
    threadId: z.string(),
    resourceId: z.string(),
    runId: z.string(),
    extracted: z.number(),
    graded: z.number(),
    logged: z.number(),
    curated: z.number(),
    skipped: z.number(),
    detail: z.string(),
  }),
  outputSchema: z.object({
    extracted: z.number(),
    graded: z.number(),
    logged: z.number(),
    curated: z.number(),
    skipped: z.number(),
    detail: z.string(),
  }),
  execute: async ({ inputData }) => {
    const { appendDailyLog } = await import('../memory/blocks.js');
    const summary =
      `Learning pass on thread ${inputData.threadId}: ${inputData.detail} ` +
      `Logged ${inputData.logged}, curated ${inputData.curated} to MEMORY.md, ` +
      `skipped ${inputData.skipped} already known.`;
    await appendDailyLog(summary);
    await traceEvent(inputData.runId, 'run-stopped', { where: 'log-outcome', why: 'done' });
    await closeRun(inputData.runId, 'done', summary);
    return {
      extracted: inputData.extracted,
      graded: inputData.graded,
      logged: inputData.logged,
      curated: inputData.curated,
      skipped: inputData.skipped,
      detail: summary,
    };
  },
});

export const learnFromChatsWorkflow = createWorkflow({
  id: 'learn-from-chats-workflow',
  description:
    'Automatic learning from a chat exchange: worker extracts with the agent\'s own model, grader checks the items in a separate context against MEMORY.md, recorder writes what lasts to the block memory, outcome logged. No permit needed — writing to Kumwai\'s own memory is internal work.',
  inputSchema: learnInput,
  outputSchema: z.object({
    extracted: z.number(),
    graded: z.number(),
    logged: z.number(),
    curated: z.number(),
    skipped: z.number(),
    detail: z.string(),
  }),
})
  .then(extractStep)
  .then(gradeStep)
  .then(recordStep)
  .then(logOutcomeStep)
  .commit();

// Re-exported so the tool and the workflow stay one learning path.
export { learnFromChats };
