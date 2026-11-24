/**
 * Kumwai — harness: the run-result file (result.md).
 *
 * Background runs archive their answer as they finish, so the answer
 * survives any timeout: the chat can die at the ~100s Cloudflare cutoff
 * and the result is still on disk, in short blocks, ready to be read
 * back or rendered. One directory per run: workspace/runs/<runId>/
 * (the trace stays a flat file, workspace/runs/<runId>.jsonl — the
 * directory and the file never collide).
 *
 * Shape (workspace/runs/<runId>/result.md):
 *
 *   # Run result — <runId>
 *   status: working | done | partial | failed
 *   updated: <iso timestamp>
 *   workflow: <workflow id>
 *
 *   <block 1>
 *
 *   <block 2>
 *
 * Blocks are short (<= ~600 chars): one block is one bubble in the
 * chat, and a short block never dies at the cutoff the way one giant
 * reply does. Splitting is deterministic — no model judgement: split
 * on blank lines and headings first, then hard-split long paragraphs
 * at sentence ends. A block is never cut mid-word unless a single word
 * itself is longer than the cap.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { WORKSPACE_DIR } from '../tools/workspace.js';

export type RunResultStatus = 'working' | 'done' | 'partial' | 'failed';

export interface RunResult {
  runId: string;
  workflow: string;
  status: RunResultStatus;
  updated: string;
  blocks: string[];
  detail?: string;
}

/** A block is one chat bubble: short enough to render and to survive the cutoff. */
export const MAX_BLOCK_CHARS = 600;

function safeRunId(runId: string): string {
  return runId.replace(/[^a-zA-Z0-9_-]/g, '-');
}

export function resultDir(runId: string, baseDir = path.join(WORKSPACE_DIR, 'runs')): string {
  return path.join(baseDir, safeRunId(runId));
}

export function resultFilePath(
  runId: string,
  baseDir = path.join(WORKSPACE_DIR, 'runs'),
): string {
  return path.join(resultDir(runId, baseDir), 'result.md');
}

/** Split one long paragraph at sentence ends until every piece fits the cap. */
function splitLongParagraph(paragraph: string, maxChars: number): string[] {
  if (paragraph.length <= maxChars) return [paragraph];
  // Sentences end on . ! ? followed by space (or end of string).
  const sentences = paragraph.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) ?? [paragraph];
  const blocks: string[] = [];
  let current = '';
  for (const raw of sentences) {
    const sentence = raw.trim();
    if (!sentence) continue;
    if (current && current.length + 1 + sentence.length > maxChars) {
      blocks.push(current);
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
    // One sentence longer than the cap: hard-split it on word boundaries.
    while (current.length > maxChars) {
      let cut = current.lastIndexOf(' ', maxChars);
      if (cut < maxChars * 0.5) cut = maxChars;
      blocks.push(current.slice(0, cut).trim());
      current = current.slice(cut).trim();
    }
  }
  if (current) blocks.push(current);
  return blocks.filter(b => b.length > 0);
}

/**
 * Deterministic block split. Paragraphs (blank-line separated) stay
 * whole when they fit; a long paragraph splits at sentence ends. A
 * markdown heading stays attached to the paragraph that follows it.
 */
export function splitBlocks(text: string, maxChars = MAX_BLOCK_CHARS): string[] {
  const clean = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!clean) return [];
  const chunks = clean.split(/\n\s*\n/).map(c => c.trim()).filter(Boolean);
  const blocks: string[] = [];
  let pendingHeading = '';
  for (const chunk of chunks) {
    if (/^#{1,6}\s/.test(chunk) && chunk.split('\n').length === 1) {
      // A heading alone on its line: carry it onto the next block.
      pendingHeading = pendingHeading ? `${pendingHeading}\n${chunk}` : chunk;
      continue;
    }
    const withHeading = pendingHeading ? `${pendingHeading}\n${chunk}` : chunk;
    pendingHeading = '';
    blocks.push(...splitLongParagraph(withHeading, maxChars));
  }
  if (pendingHeading) blocks.push(pendingHeading);
  return blocks.filter(b => b.length > 0);
}

/** Write (or rewrite) a run's result file. Small file, whole rewrite — the trace stays append-only. The file holds every block: it is the archive, so nothing is truncated here. */
export async function writeResult(
  runId: string,
  opts: { workflow: string; status: RunResultStatus; blocks: string[]; detail?: string },
  baseDir = path.join(WORKSPACE_DIR, 'runs'),
): Promise<string> {
  const dir = resultDir(runId, baseDir);
  await fs.mkdir(dir, { recursive: true });
  const file = [
    `# Run result — ${runId}`,
    `status: ${opts.status}`,
    `updated: ${new Date().toISOString()}`,
    `workflow: ${opts.workflow}`,
    ...(opts.detail ? [`detail: ${opts.detail}`] : []),
    '',
    opts.blocks.join('\n\n'),
    '',
  ].join('\n');
  await fs.writeFile(resultFilePath(runId, baseDir), file, 'utf8');
  return resultFilePath(runId, baseDir);
}

/** Read a run's result back. Null when the run never wrote one. */
export async function readResult(
  runId: string,
  baseDir = path.join(WORKSPACE_DIR, 'runs'),
): Promise<RunResult | null> {
  let raw: string;
  try {
    raw = await fs.readFile(resultFilePath(runId, baseDir), 'utf8');
  } catch {
    return null;
  }
  const lines = raw.split('\n');
  const statusLine = lines.find(l => l.startsWith('status:')) ?? '';
  const updatedLine = lines.find(l => l.startsWith('updated:')) ?? '';
  const workflowLine = lines.find(l => l.startsWith('workflow:')) ?? '';
  const detailLine = lines.find(l => l.startsWith('detail:'));
  const status = statusLine.replace('status:', '').trim() as RunResultStatus;
  const body = raw.split(/\n\s*\n/).slice(1).join('\n\n').trim();
  const blocks = body ? splitBlocks(body) : [];
  return {
    runId,
    workflow: workflowLine.replace('workflow:', '').trim(),
    status: ['working', 'done', 'partial', 'failed'].includes(status) ? status : 'working',
    updated: updatedLine.replace('updated:', '').trim(),
    blocks,
    detail: detailLine?.replace('detail:', '').trim(),
  };
}
