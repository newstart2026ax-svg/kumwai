/**
 * Kumwai — block memory.
 *
 * Memory styled after Geas's own memory system (see docs/kumwai-memory-architecture.md).
 * The shape is the point: memory is not one flat database. It is layers, and
 * each layer is a BLOCK — a person, a day, a project, a decision — with an
 * index line. Search hits a block, not a haystack; the agent opens the block
 * and reads it whole.
 *
 * Layout (under KUMWAI_MEMORY_DIR, default ./memory):
 *   MEMORY.md            curated file — what lasts
 *   <YYYY-MM-DD>.md      dated daily logs — what happened
 *   people/<slug>.md     one page per person
 *   groups/<slug>.md     one page per circle
 *   index/INDEX.md       the map — what lives where
 *
 * This is the source of truth. Mem0 (mem0-learning.ts) is the learning
 * accelerator on top of it — it extracts and recalls, but the blocks are
 * what gets read, corrected, and kept.
 */
import { promises as fs } from 'node:fs';
import type { Dirent } from 'node:fs';
import path from 'node:path';
import { env } from '../config.js';

export const MEMORY_ROOT = path.resolve(env.KUMWAI_MEMORY_DIR);

export interface Block {
  /** Relative path inside the memory root, e.g. "people/seth.md". */
  path: string;
  /** Block kind: curated, day, person, group, index. */
  kind: 'curated' | 'day' | 'person' | 'group' | 'index' | 'other';
  /** First heading, or the file name. */
  title: string;
  content: string;
}

const KIND_BY_DIR: Record<string, Block['kind']> = {
  people: 'person',
  groups: 'group',
  index: 'index',
};

function kindOf(rel: string): Block['kind'] {
  if (rel === 'MEMORY.md') return 'curated';
  if (/^\d{4}-\d{2}-\d{2}\.md$/.test(rel)) return 'day';
  const dir = rel.split('/')[0];
  return KIND_BY_DIR[dir] ?? 'other';
}

function titleOf(content: string, rel: string): string {
  const heading = content.match(/^#\s+(.+)$/m);
  return heading ? heading[1].trim() : rel;
}

async function listBlockFiles(dir: string, base: string): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(base, full);
    if (entry.isDirectory()) {
      out.push(...(await listBlockFiles(full, base)));
    } else if (entry.name.endsWith('.md')) {
      out.push(rel);
    }
  }
  return out.sort();
}

/** Read every block in the memory store. */
export async function listBlocks(): Promise<Block[]> {
  const files = await listBlockFiles(MEMORY_ROOT, MEMORY_ROOT);
  const blocks: Block[] = [];
  for (const rel of files) {
    const content = await fs.readFile(path.join(MEMORY_ROOT, rel), 'utf8');
    blocks.push({ path: rel, kind: kindOf(rel), title: titleOf(content, rel), content });
  }
  return blocks;
}

/** Read one block by relative path. Returns null when it does not exist. */
export async function readBlock(rel: string): Promise<Block | null> {
  const safe = path.normalize(rel).replace(/^(\.\.(\/|\\|$))+/, '');
  const full = path.join(MEMORY_ROOT, safe);
  if (!full.startsWith(MEMORY_ROOT)) return null;
  try {
    const content = await fs.readFile(full, 'utf8');
    return { path: safe, kind: kindOf(safe), title: titleOf(content, safe), content };
  } catch {
    return null;
  }
}

export interface BlockHit {
  block: Block;
  score: number;
  excerpt: string;
}

function excerptFor(content: string, terms: string[]): string {
  const lower = content.toLowerCase();
  let best = -1;
  for (const term of terms) {
    const i = lower.indexOf(term);
    if (i !== -1 && (best === -1 || i < best)) best = i;
  }
  if (best === -1) return content.slice(0, 200);
  const start = Math.max(0, best - 80);
  return content.slice(start, start + 280).replace(/\s+/g, ' ').trim();
}

/**
 * Search the blocks by plain keyword scoring — no model, no key needed.
 * Terms are matched case-insensitively; a block scores for each term it
 * contains, with a bonus when the term appears in the title. Returns the
 * best blocks first. This is the always-available recall path; Mem0's
 * semantic recall is the accelerator, not the replacement.
 */
export async function searchBlocks(query: string, limit = 5): Promise<BlockHit[]> {
  const terms = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(t => t.length > 2);
  if (terms.length === 0) return [];

  const blocks = await listBlocks();
  const hits: BlockHit[] = [];
  for (const block of blocks) {
    const hay = block.content.toLowerCase();
    const title = block.title.toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (hay.includes(term)) score += 1;
      if (title.includes(term)) score += 2;
      // A term in the path (e.g. a person's slug) counts too.
      if (block.path.toLowerCase().includes(term)) score += 1;
    }
    if (score > 0) {
      hits.push({ block, score, excerpt: excerptFor(block.content, terms) });
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Today's daily-log file name, e.g. "2026-11-12.md". */
export function todayLogName(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}.md`;
}

/** Append an entry to today's daily log, creating it with a header if new. */
export async function appendDailyLog(entry: string, date = new Date()): Promise<string> {
  const name = todayLogName(date);
  const full = path.join(MEMORY_ROOT, name);
  await fs.mkdir(path.dirname(full), { recursive: true });
  let existing = '';
  try {
    existing = await fs.readFile(full, 'utf8');
  } catch {
    existing = `# ${name.replace('.md', '')}\n\n`;
  }
  const stamp = date.toTimeString().slice(0, 5);
  await fs.writeFile(full, `${existing}- ${stamp} — ${entry}\n`, 'utf8');
  return name;
}

/**
 * Record a durable fact in the curated file, under the given section
 * heading (created if missing). This is the "what lasts" write path.
 */
export async function recordCuratedFact(section: string, fact: string): Promise<void> {
  const full = path.join(MEMORY_ROOT, 'MEMORY.md');
  await fs.mkdir(path.dirname(full), { recursive: true });
  let content = '';
  try {
    content = await fs.readFile(full, 'utf8');
  } catch {
    content = '# MEMORY.md\n\n<!-- Curated long-term memory: durable facts, preferences, commitments. -->\n';
  }
  const heading = `## ${section}`;
  if (!content.includes(heading)) {
    content = `${content.replace(/\s+$/, '')}\n\n${heading}\n`;
  }
  const lines = content.split('\n');
  const idx = lines.findIndex(l => l.trim() === heading);
  lines.splice(idx + 1, 0, `- ${fact}`);
  await fs.writeFile(full, lines.join('\n'), 'utf8');
}
