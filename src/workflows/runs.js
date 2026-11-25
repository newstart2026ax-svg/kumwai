/**
 * Kumwai — background-run registry (plain Node rebuild, Nov 24, 2026).
 *
 * Replaces Mastra's workflow run store. A run is:
 * - an in-memory record (status, workflow, input, result, detail) for
 *   the HTTP endpoints, and
 * - files on disk (workspace/runs/<runId>/result.md, .jsonl trace,
 *   suspended.json / resume.json) as the durable truth — so a run's
 *   answer survives a server restart and the chat can read it back.
 *
 * Statuses the chat page understands (it polls
 * GET /api/workflows/:id/runs/:runId?fields=result,steps):
 *   success    — done; result.blocks render as chat bubbles
 *   failed     — run.result.detail explains why
 *   canceled / bailed — treated like failed by the page
 *   suspended  — waiting on a permit (human approval)
 *   anything else ("working") — still running; the page keeps polling
 *     up to ~10 minutes, then tells Seth the answer lands in result.md.
 *
 * The registry is also what the permit gate writes to when a run
 * suspends, and what the resume endpoint reads to continue it.
 */
import { readResult } from '../harness/result.js';

const runs = new Map(); // runId -> { runId, workflowId, status, input, result, detail, createdAt, updatedAt }

export function createRunRecord(runId, workflowId, input) {
  const rec = {
    runId,
    workflowId,
    status: 'working',
    input,
    result: null,
    detail: '',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  runs.set(runId, rec);
  return rec;
}

export function getRunRecord(runId) {
  return runs.get(runId) ?? null;
}

export function setRunStatus(runId, status, extra = {}) {
  const rec = runs.get(runId);
  if (!rec) return null;
  rec.status = status;
  rec.updatedAt = new Date().toISOString();
  Object.assign(rec, extra);
  return rec;
}

export function setRunResult(runId, result, detail = '') {
  const rec = runs.get(runId);
  if (!rec) return null;
  rec.result = result;
  rec.detail = detail;
  rec.updatedAt = new Date().toISOString();
  return rec;
}

/**
 * The shape the chat page polls. result.md on disk is the source of
 * truth for blocks: a run that finished before a server restart still
 * renders, because the file outlives the process.
 */
export async function runPollShape(runId) {
  const rec = runs.get(runId);
  const file = await readResult(runId);
  if (!rec && !file) return null;
  const status = rec?.status ?? (file ? (file.status === 'done' || file.status === 'partial' ? 'success' : file.status === 'failed' ? 'failed' : 'working') : 'working');
  const blocks = rec?.result?.blocks ?? file?.blocks ?? [];
  const detail = rec?.detail ?? rec?.result?.detail ?? file?.detail ?? '';
  return {
    runId,
    workflowId: rec?.workflowId ?? file?.workflow ?? '',
    status,
    result: { blocks, detail, status: file?.status ?? status },
    steps: [],
  };
}
