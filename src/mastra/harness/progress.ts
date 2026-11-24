/**
 * Kumwai — harness: the run-state file (PROGRESS.md).
 *
 * Harness layer 1 (Nov 24, 2026). The context window is RAM and the
 * harness is the disk: decisions, dead ends, and open risks live in
 * files, not in the chat. This is how a run survives a crash, a context
 * reset, or the ~100s Cloudflare cutoff — the next session inherits the
 * work, not just the chat history.
 *
 * Shape (workspace/PROGRESS.md, append-only — a crash can never lose
 * what is already written):
 *
 *   ## run <id> — <goal>
 *   - opened <iso timestamp>
 *   - contract
 *     - goal: ...
 *     - output: ...
 *     - done_when: a; b; c
 *   - [HH:MM] TRIED <what> → <result>
 *   - [HH:MM] DEAD END <what>
 *   - [HH:MM] NEXT <what>
 *   - [HH:MM] CLOSED <outcome> — <detail>
 *
 * Written by workflow code (internal work, like the daily log) — not
 * through the permit-gated file tool, so keeping state current never
 * costs Seth a tap. The agent READS it at the start of a multi-step
 * task (reads need no permit).
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { WORKSPACE_DIR } from '../tools/workspace.js';
import { formatContract, type TaskContract } from './contract.js';

export function progressFilePath(): string {
  return path.join(WORKSPACE_DIR, 'PROGRESS.md');
}

/** Run ids are timestamped so a crash, a retry, and a fresh run never collide. */
export function newRunId(prefix = 'run'): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return `${prefix}-${stamp}`;
}

function stamp(date = new Date()): string {
  return date.toTimeString().slice(0, 5);
}

async function appendLine(file: string, line: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  let existing = '';
  try {
    existing = await fs.readFile(file, 'utf8');
  } catch {
    existing = '# PROGRESS.md\n\n<!-- Run state. Decisions, dead ends, next checks — so a session survives a crash, a context reset, or the ~100s cutoff. Append-only: never rewrite history, only add to it. -->\n';
  }
  await fs.writeFile(file, `${existing}${line}\n`, 'utf8');
}

/** Open a run: header + the contract, so the finish line is on record before anything moves. */
export async function openRun(
  runId: string,
  goal: string,
  contract?: TaskContract,
  file = progressFilePath(),
): Promise<void> {
  const header = `\n## run ${runId} — ${goal}\n- opened ${new Date().toISOString()}`;
  const contractBlock = contract
    ? `\n- contract\n${formatContract(contract)
        .split('\n')
        .map(l => `    ${l}`)
        .join('\n')}`
    : '';
  await appendLine(file, `${header}${contractBlock}`);
}

/** What was tried, and what came back. A try without a result is not recorded — record both. */
export async function recordTried(
  runId: string,
  what: string,
  result: string,
  file = progressFilePath(),
): Promise<void> {
  await appendLine(file, `- [${stamp()}] ${runId} TRIED ${what} → ${result}`);
}

/** A dead end, written down so the next attempt does not walk into it again. */
export async function recordDeadEnd(
  runId: string,
  what: string,
  file = progressFilePath(),
): Promise<void> {
  await appendLine(file, `- [${stamp()}] ${runId} DEAD END ${what}`);
}

/** The next check, so a resumed session knows exactly where to pick up. */
export async function setNextCheck(
  runId: string,
  what: string,
  file = progressFilePath(),
): Promise<void> {
  await appendLine(file, `- [${stamp()}] ${runId} NEXT ${what}`);
}

/** Close a run with its outcome. Closed runs are history — reopening one starts a new run. */
export async function closeRun(
  runId: string,
  outcome: string,
  detail = '',
  file = progressFilePath(),
): Promise<void> {
  await appendLine(
    file,
    `- [${stamp()}] ${runId} CLOSED ${outcome}${detail ? ` — ${detail}` : ''}`,
  );
}

/** Read the whole run-state file (empty string when nothing has run yet). */
export async function readProgress(file = progressFilePath()): Promise<string> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch {
    return '';
  }
}
