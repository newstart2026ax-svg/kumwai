/**
 * Kumwai — learn-from-chats tool.
 *
 * The handle the agent holds on the learning layer. After a substantive
 * exchange she calls this with the exchange's messages; the core
 * (memory/learn-from-chats.ts) extracts what lasts with her own model
 * and writes it to her block memory. Same core the learn-from-chats
 * workflow runs — one learning path, two doors in.
 *
 * Internal work: writing to her own memory needs no permit, the same as
 * reading it. The tool never touches anyone else's records and never
 * sends anything anywhere.
 */
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { learnFromChats } from '../memory/learn-from-chats.js';

export const learnFromChatsTool = createTool({
  id: 'learn-from-chats',
  description:
    'Learn from a chat exchange. Extracts the durable parts — facts, preferences, decisions, commitments, corrections — with your own model and writes them to your block memory (daily log always, MEMORY.md when durable and new). Call this after a substantive exchange so what mattered is retained. Most chat extracts to nothing, and that is correct — only record what lasts.',
  inputSchema: z.object({
    messages: z
      .array(z.object({ role: z.string(), content: z.string() }))
      .min(1)
      .describe('The exchange to learn from, as role/content pairs.'),
  }),
  outputSchema: z.object({
    extracted: z.number(),
    graded: z.number(),
    logged: z.number(),
    curated: z.number(),
    skipped: z.number(),
    detail: z.string(),
  }),
  execute: async input => {
    return learnFromChats(input.messages);
  },
});
