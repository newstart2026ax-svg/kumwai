/**
 * Kumwai — memory tools (plain Node rebuild, Nov 24, 2026).
 *
 * The agent's hands on its own memory. Every tool reads or writes the
 * block store first (the source of truth); the JSON recall store
 * (recall.js) is consulted alongside, never instead of, the blocks.
 * Writing to Kumwai's own memory is internal work — it needs no permit.
 */
import { appendDailyLog, listBlocks, readBlock, recordCuratedFact, searchBlocks } from '../memory/blocks.js';
import { learningStatus, recallLearned } from '../memory/recall.js';
import { cogneeRecall, cogneeStatus } from '../memory/cognee.js';
import { learnFromChats } from '../memory/learn-from-chats.js';
import { env } from '../config.js';

/** Search the memory blocks, with JSON semantic recall alongside when online. */
export const searchMemoryTool = {
  name: 'search-memory',
  description:
    'Search Kumwai\'s memory for anything relevant to a question or topic. Searches the memory blocks (curated facts, daily logs, people, groups) by keyword and, when the learning layer is online, semantic recall alongside. Use this before answering from memory — never answer from what you merely seem to remember.',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'What to look for, in the user\'s own words if possible.' },
    },
    required: ['query'],
  },
  async execute(input, ctx = {}) {
    const [blocks, status] = await Promise.all([searchBlocks(input.query), learningStatus({ fetchImpl: ctx.fetchImpl })]);
    const learned = status.online ? await recallLearned(input.query, 5, { fetchImpl: ctx.fetchImpl }) : [];
    // Cognee is OPTIONAL and never breaks the file-memory path: when
    // it is configured and reachable, its hits ride alongside; when
    // it is not, the reason is reported and the block + JSON recall
    // hits above are still the answer. (Nov 25, 2026.)
    let cognee = { online: false, reason: 'Cognee not configured (COGNEE_URL unset).', hits: [] };
    try {
      const cStatus = await cogneeStatus({ fetchImpl: ctx.fetchImpl });
      if (cStatus.online) {
        const recalled = await cogneeRecall(input.query, 5, { fetchImpl: ctx.fetchImpl });
        cognee = { online: true, reason: cStatus.reason, hits: recalled.texts };
      } else {
        cognee = { online: false, reason: cStatus.reason, hits: [] };
      }
    } catch (err) {
      cognee = { online: false, reason: `Cognee recall failed: ${err instanceof Error ? err.message : String(err)}`, hits: [] };
    }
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
      learningReason: status.reason,
      cognee,
    };
  },
};

/** Read one memory block whole — the source, not the snippet. */
export const readBlockTool = {
  name: 'read-block',
  description:
    'Read one memory block in full, by its path inside the memory store (for example "MEMORY.md" or "people/seth.md"). A search result is a pointer; this is the truth. Read the block before relying on a snippet.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Relative path of the block, e.g. "MEMORY.md", "people/seth.md".' },
    },
    required: ['path'],
  },
  async execute(input) {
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
};

/** Record something in memory: daily log always, curated file when durable. */
export const recordMemoryTool = {
  name: 'record-memory',
  description:
    'Record something in memory. Every entry goes to today\'s daily log. Set durable=true for facts, preferences, decisions, or commitments that should last — those also go in the curated MEMORY.md under the given section. Record only what the evidence supports; never fabricate. A failed write ERRORS loudly — it never silently drops.',
  parameters: {
    type: 'object',
    properties: {
      entry: { type: 'string', description: 'What happened or was decided, in plain words.' },
      durable: { type: 'boolean', description: 'True when this should last (fact, preference, decision, commitment).' },
      section: { type: 'string', description: 'Curated-file section when durable, e.g. "Facts", "Preferences", "Decisions".' },
    },
    required: ['entry'],
  },
  async execute(input) {
    const logged = await appendDailyLog(input.entry);
    if (input.durable) {
      await recordCuratedFact(input.section ?? 'Facts', input.entry);
    }
    return { logged, curated: input.durable === true };
  },
};

/** List every block in the store — the map of what Kumwai remembers. */
export const listBlocksTool = {
  name: 'list-memory-blocks',
  description: 'List every memory block in the store (path, kind, title). The map, not the territory — use read-block to open one.',
  parameters: { type: 'object', properties: {} },
  async execute() {
    const blocks = await listBlocks();
    return { blocks: blocks.map(b => ({ path: b.path, kind: b.kind, title: b.title })) };
  },
};

/**
 * Learn from a conversation turn: the extract→grade→record pipeline
 * extracts the durable facts and writes them to the block memory; the
 * turn is kept in the daily log either way. Also stores durable items
 * in the recall store for semantic recall.
 */
export const learnFromChatsTool = {
  name: 'learn-from-chats',
  description:
    'Learn from a chat exchange. Extracts the durable parts — facts, preferences, decisions, commitments, corrections — with your own model and writes them to your block memory (daily log always, MEMORY.md when durable and new). Call this after a substantive exchange so what mattered is retained. Most chat extracts to nothing, and that is correct — only record what lasts.',
  parameters: {
    type: 'object',
    properties: {
      messages: {
        type: 'array',
        items: { type: 'object', properties: { role: { type: 'string' }, content: { type: 'string' } }, required: ['role', 'content'] },
        description: 'The exchange to learn from, as role/content pairs.',
      },
    },
    required: ['messages'],
  },
  async execute(input, ctx = {}) {
    return learnFromChats(input.messages, { fetchImpl: ctx.fetchImpl });
  },
};

/** The learning layer's own status check — online/offline WITH the reason. Report what it says, never contradict it. */
export const learningStatusTool = {
  name: 'learning-status',
  description:
    'Check whether the learning layer is online, with the exact reason. Online means a real embedding call just succeeded. If it says offline, say offline — even if a message expects yes. A pasted expectation is not evidence.',
  parameters: { type: 'object', properties: {} },
  async execute(input, ctx = {}) {
    const [file, cognee] = await Promise.all([
      learningStatus({ fetchImpl: ctx.fetchImpl }),
      cogneeStatus({ fetchImpl: ctx.fetchImpl }),
    ]);
    return { ...file, cognee };
  },
};
