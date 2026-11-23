/**
 * Kumwai — learn-from-chats workflow.
 *
 * The automatic learning layer, as a workflow:
 *
 *   1. extract — the agent's own model (OpenRouter) pulls the durable
 *      items out of the exchange: facts, preferences, decisions,
 *      commitments, corrections. Strict prompt; most chat extracts to
 *      nothing, and that is correct.
 *   2. record — every item goes to the daily log; durable ones go to
 *      MEMORY.md too, unless already recorded there (dedupe by keyword
 *      hit). The blocks are the source of truth.
 *   3. log-outcome — a one-line summary in the daily log, so the loop
 *      and Seth can see what was learned.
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
});

const extractStep = createStep({
  id: 'extract',
  description: 'Pull the durable items out of the exchange with the agent\'s own model.',
  inputSchema: learnInput,
  outputSchema: z.object({
    threadId: z.string(),
    resourceId: z.string(),
    items: z.array(
      z.object({ text: z.string(), durable: z.boolean(), section: z.string() }),
    ),
    detail: z.string(),
  }),
  execute: async ({ inputData }) => {
    const { extractLearnedItems } = await import('../memory/learn-from-chats.js');
    const { items, detail } = await extractLearnedItems(inputData.messages);
    return {
      threadId: inputData.threadId,
      resourceId: inputData.resourceId,
      items: items as LearnedItem[],
      detail,
    };
  },
});

const recordStep = createStep({
  id: 'record',
  description: 'Write what lasts to the blocks: daily log always, MEMORY.md when durable and new.',
  inputSchema: z.object({
    threadId: z.string(),
    resourceId: z.string(),
    items: z.array(
      z.object({ text: z.string(), durable: z.boolean(), section: z.string() }),
    ),
    detail: z.string(),
  }),
  outputSchema: z.object({
    threadId: z.string(),
    resourceId: z.string(),
    extracted: z.number(),
    logged: z.number(),
    curated: z.number(),
    skipped: z.number(),
    detail: z.string(),
  }),
  execute: async ({ inputData }) => {
    const { recordLearnedItems } = await import('../memory/learn-from-chats.js');
    const recorded = await recordLearnedItems(inputData.items as LearnedItem[]);
    return {
      threadId: inputData.threadId,
      resourceId: inputData.resourceId,
      extracted: inputData.items.length,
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
    extracted: z.number(),
    logged: z.number(),
    curated: z.number(),
    skipped: z.number(),
    detail: z.string(),
  }),
  outputSchema: z.object({
    extracted: z.number(),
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
    return {
      extracted: inputData.extracted,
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
    'Automatic learning from a chat exchange: extract what lasts with the agent\'s own model, write it to the block memory, log the outcome. No permit needed — writing to Kumwai\'s own memory is internal work.',
  inputSchema: learnInput,
  outputSchema: z.object({
    extracted: z.number(),
    logged: z.number(),
    curated: z.number(),
    skipped: z.number(),
    detail: z.string(),
  }),
})
  .then(extractStep)
  .then(recordStep)
  .then(logOutcomeStep)
  .commit();
