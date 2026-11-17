/**
 * Kumwai — memory tools.
 *
 * The agent's hands on its own memory. Every tool reads or writes the
 * block store first (the source of truth); the Mem0 learning layer is
 * consulted alongside, never instead of, the blocks.
 */
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { appendDailyLog, listBlocks, readBlock, recordCuratedFact, searchBlocks } from '../memory/blocks.js';
import { learnFromConversation, learningStatus, recallLearned } from '../memory/mem0-learning.js';
import { env } from '../config.js';

/** Search the memory blocks, with Mem0 semantic recall alongside when online. */
export const searchMemoryTool = createTool({
  id: 'search-memory',
  description:
    'Search Kumwai\'s memory for anything relevant to a question or topic. Searches the memory blocks (curated facts, daily logs, people, groups) by keyword and, when the learning layer is online, Mem0 semantic recall alongside. Use this before answering from memory — never answer from what you merely seem to remember.',
  inputSchema: z.object({
    query: z.string().describe('What to look for, in the user\'s own words if possible.'),
  }),
  outputSchema: z.object({
    blocks: z.array(
      z.object({
        path: z.string(),
        kind: z.string(),
        title: z.string(),
        excerpt: z.string(),
        score: z.number(),
      }),
    ),
    learned: z.array(z.object({ memory: z.string(), score: z.number().optional() })),
    learningOnline: z.boolean(),
  }),
  execute: async input => {
    const [blocks, status] = await Promise.all([searchBlocks(input.query), learningStatus()]);
    const learned = status.online ? await recallLearned(input.query) : [];
    return {
      blocks: blocks.map(h => ({
        path: h.block.path,
        kind: h.block.kind,
        title: h.block.title,
        excerpt: h.excerpt,
        score: h.score,
      })),
      learned,
      learningOnline: status.online,
    };
  },
});

/** Read one memory block whole — the source, not the snippet. */
export const readBlockTool = createTool({
  id: 'read-block',
  description:
    'Read one memory block in full, by its path inside the memory store (for example "MEMORY.md" or "people/seth.md"). A search result is a pointer; this is the truth. Read the block before relying on a snippet.',
  inputSchema: z.object({
    path: z.string().describe('Relative path of the block, e.g. "MEMORY.md", "people/seth.md".'),
  }),
  outputSchema: z.object({
    found: z.boolean(),
    path: z.string(),
    kind: z.string().optional(),
    title: z.string().optional(),
    content: z.string().optional(),
  }),
  execute: async input => {
    const block = await readBlock(input.path);
    if (!block) return { found: false, path: input.path };
    return {
      found: true,
      path: block.path,
      kind: block.kind,
      title: block.title,
      content: block.content,
    };
  },
});

/** Record something in memory: daily log always, curated file when durable. */
export const recordMemoryTool = createTool({
  id: 'record-memory',
  description:
    'Record something in memory. Every entry goes to today\'s daily log. Set durable=true for facts, preferences, decisions, or commitments that should last — those also go in the curated MEMORY.md under the given section. Record only what the evidence supports; never fabricate.',
  inputSchema: z.object({
    entry: z.string().describe('What happened or was decided, in plain words.'),
    durable: z.boolean().default(false).describe('True when this should last (fact, preference, decision, commitment).'),
    section: z.string().default('Facts').describe('Curated-file section when durable, e.g. "Facts", "Preferences", "Decisions".'),
  }),
  outputSchema: z.object({ logged: z.string(), curated: z.boolean() }),
  execute: async input => {
    const logged = await appendDailyLog(input.entry);
    if (input.durable) {
      await recordCuratedFact(input.section, input.entry);
    }
    return { logged, curated: input.durable };
  },
});

/**
 * Learn from a conversation turn: Mem0 extracts the durable facts, and the
 * turn is kept in the daily log either way. Also feeds the agent's working
 * memory through Mastra's own Memory — this tool is the explicit learning
 * step; the agent should call it after a substantive exchange.
 */
export const learnFromConversationTool = createTool({
  id: 'learn-from-conversation',
  description:
    'Learn from a conversation turn. The learning layer (Mem0) extracts durable facts from the messages and stores them for recall; the turn is also written to today\'s daily log. Call this after a substantive exchange so Kumwai retains what mattered. When the learning layer is offline (no API key) the turn is kept in the log only.',
  inputSchema: z.object({
    messages: z
      .array(z.object({ role: z.string(), content: z.string() }))
      .describe('The conversation turn, as role/content pairs.'),
  }),
  outputSchema: z.object({ learned: z.boolean(), detail: z.string() }),
  execute: async input => {
    const result = await learnFromConversation(input.messages, env.KUMWAI_USER_ID);
    await appendDailyLog(`Learned from conversation — ${result.detail}`);
    return result;
  },
});

/** List every block in the store — the map of what Kumwai remembers. */
export const listBlocksTool = createTool({
  id: 'list-memory-blocks',
  description: 'List every memory block in the store (path, kind, title). The map, not the territory — use read-block to open one.',
  inputSchema: z.object({}),
  outputSchema: z.object({
    blocks: z.array(z.object({ path: z.string(), kind: z.string(), title: z.string() })),
  }),
  execute: async () => {
    const blocks = await listBlocks();
    return { blocks: blocks.map(b => ({ path: b.path, kind: b.kind, title: b.title })) };
  },
});
