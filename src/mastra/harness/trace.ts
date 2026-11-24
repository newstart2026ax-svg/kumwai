/**
 * Kumwai — harness: the per-run trace log.
 *
 * Harness layer 1 (Nov 24, 2026). Every run leaves a trail you can
 * actually read: what context was loaded, which tools ran, what each
 * step cost, and where it stopped. If you can't replay it, you can't
 * debug it.
 *
 * Shape: one append-only JSONL file per run, workspace/runs/<runId>.jsonl.
 * One line per event — a line is a fact, and a file of facts replays.
 * Token counts are recorded where the caller knows them (workflow steps
 * know their model calls; agent turns do not surface usage here, so
 * those events record what is known and say nothing about the rest).
 *
 * Event types (all carry ts + type; the rest is free-form):
 *   run-started    goal, contract
 *   context-loaded which blocks / files were read into the run
 *   tool-called    tool name, status
 *   model-called   model, tokens in/out where known
 *   check          check name, passed, expected, saw
 *   node-passed / node-failed   graph node outcome (freeze marker)
 *   run-stopped    where, why (timeout, escalated, failed, done)
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { WORKSPACE_DIR } from '../tools/workspace.js';

export interface TraceEvent {
  ts: string;
  type: string;
  [key: string]: unknown;
}

export function traceDir(baseDir = path.join(WORKSPACE_DIR, 'runs')): string {
  return baseDir;
}

export function traceFilePath(runId: string, baseDir = path.join(WORKSPACE_DIR, 'runs')): string {
  const safe = runId.replace(/[^a-zA-Z0-9_-]/g, '-');
  return path.join(baseDir, `${safe}.jsonl`);
}

/** First line of a run's trace: what it set out to do, and its finish line. */
export async function startTrace(
  runId: string,
  goal: string,
  contract?: unknown,
  baseDir = path.join(WORKSPACE_DIR, 'runs'),
): Promise<void> {
  await traceEvent(runId, 'run-started', { goal, contract: contract ?? null }, baseDir);
}

/** Append one event to a run's trace. Append-only — a crash loses at most the in-flight line. */
export async function traceEvent(
  runId: string,
  type: string,
  data: Record<string, unknown> = {},
  baseDir = path.join(WORKSPACE_DIR, 'runs'),
): Promise<void> {
  const file = traceFilePath(runId, baseDir);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const event: TraceEvent = { ts: new Date().toISOString(), type, ...data };
  await fs.appendFile(file, `${JSON.stringify(event)}\n`, 'utf8');
}

/** Read a run's trace back, in order. Empty when the run never started. */
export async function readTrace(
  runId: string,
  baseDir = path.join(WORKSPACE_DIR, 'runs'),
): Promise<TraceEvent[]> {
  try {
    const raw = await fs.readFile(traceFilePath(runId, baseDir), 'utf8');
    return raw
      .split('\n')
      .filter(l => l.trim().length > 0)
      .map(l => JSON.parse(l) as TraceEvent);
  } catch {
    return [];
  }
}
