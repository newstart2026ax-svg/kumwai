/**
 * Kumwai — outside-action workflow (plain Node rebuild, Nov 24, 2026).
 *
 * Ported from the Mastra build's workflows/outside-action.ts, as a
 * plain function. The shape of every outside-world action, enforced
 * as a workflow:
 *
 *   1. draft-action   — write down exactly what will happen, to whom, in what scope.
 *   2. await-permit    — SUSPEND. A human resumes with approve/decline
 *                        (POST /api/workflows/outside-action-workflow/runs/:runId/resume).
 *                        This is the Tether permit seam in workflow form.
 *   3. perform-action  — STUB. Records the approved action. Performs nothing
 *                        live in this build — there are no live side
 *                        effects here by design.
 *   4. record-outcome  — the outcome goes into the daily log, approved or not.
 *
 * A denial is information, not a stop: the workflow ends with
 * outcome "declined", the denial is logged, and the loop picks the next task.
 *
 * Live execution wiring (actually sending/executing through a real Tether
 * permit) is a later, separately authorized step — NOT this build.
 */
import { appendDailyLog } from '../memory/blocks.js';
import { createPermitGate } from '../tools/permit.js';
import { createRunRecord, setRunResult, setRunStatus } from './runs.js';
import { newRunId, openRun, closeRun } from '../harness/progress.js';
import { startTrace, traceEvent } from '../harness/trace.js';

export const OUTSIDE_ACTION_WORKFLOW_ID = 'outside-action-workflow';

/** Start an outside-action run in the background. Returns { runId } immediately; it suspends at the permit step. */
export async function startOutsideActionRun(input) {
  const runId = newRunId('action');
  createRunRecord(runId, OUTSIDE_ACTION_WORKFLOW_ID, input);
  runOutsideAction(input, runId).catch(err => {
    setRunStatus(runId, 'failed', { detail: err instanceof Error ? err.message : String(err) });
  });
  return { runId, workflowId: OUTSIDE_ACTION_WORKFLOW_ID };
}

async function runOutsideAction(input, runId) {
  await openRun(runId, `Outside action: ${input.action}`);
  await startTrace(runId, `Outside action: ${input.action}`);
  // 1. draft-action
  await appendDailyLog(
    `Outside action drafted: ${input.action} → ${input.target} (scope: ${input.scope})`,
  );
  await traceEvent(runId, 'context-loaded', { what: 'drafted action', action: input.action, target: input.target, scope: input.scope });

  // 2. await-permit — suspends until a human approves or declines.
  const gate = createPermitGate(runId, 'background');
  const decision = await gate.request(input);
  await traceEvent(runId, 'check', {
    check: 'permit',
    passed: decision.decision === 'approved',
    expected: 'human approval for one action, one target',
    saw: `${decision.decision}${decision.note ? ` — ${decision.note}` : ''}`,
  });

  // 3. perform-action (STUB — records, performs nothing live)
  let outcome;
  let detail;
  if (decision.decision === 'declined') {
    await appendDailyLog(
      `Outside action DECLINED at the permit step: ${input.action} → ${input.target}. Denial recorded; loop continues.`,
    );
    outcome = 'declined';
    detail = `Declined: ${decision.note || 'no reason given'}. Nothing was executed.`;
  } else {
    await appendDailyLog(
      `Outside action approved and recorded (STUB — no live side effect in this build): ${input.action} → ${input.target}.`,
    );
    outcome = 'performed-stub';
    detail =
      'Approved and recorded. This build performs no live side effects — live execution wiring is a later, separately authorized step.';
  }

  // 4. record-outcome
  await appendDailyLog(`Outside-action workflow finished: ${outcome} — ${detail}`);
  await traceEvent(runId, 'run-stopped', { where: 'record-outcome', why: outcome });
  await closeRun(runId, outcome, detail);
  setRunResult(runId, { outcome, detail }, detail);
  setRunStatus(runId, 'success');
  return { outcome, detail };
}
