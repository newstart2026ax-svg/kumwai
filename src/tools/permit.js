/**
 * Kumwai — the Tether permit seam (plain Node rebuild, Nov 24, 2026).
 *
 * THE BOUND: every action that touches the outside world — send, execute,
 * change state, spend, publish — requires a Tether permit, judged by the
 * gate. Internal work (read, think, draft) needs no permit. The loop can
 * never grant itself a permit.
 *
 * HOW PLAIN NODE IMPLEMENTS IT (no framework suspend primitive):
 * A permit request is a durable record, not a prompt instruction.
 * - `createPermitGate(runId, mode)` makes a gate for one run.
 * - `gate.request({action, target, reason, scope})` writes
 *   workspace/runs/<runId>/suspended.json (the request, in plain words)
 *   and marks the run "suspended" in the registry — the state the chat
 *   page polls and renders as "waiting on a permit".
 * - In a BACKGROUND run the request WAITS: it polls for
 *   workspace/runs/<runId>/resume.json until a human approves or
 *   declines (POST /api/workflows/:id/runs/:runId/resume). The run does
 *   not proceed until the decision lands. A decline ends the action
 *   without executing it.
 * - In a CHAT turn the request cannot wait — the reply would die at the
 *   ~100s tunnel cutoff. So it throws PermitSuspended after writing the
 *   record: the stream ends with a plain-words "waiting on a permit"
 *   reply, nothing executes, and the decision is recorded for the next
 *   turn. The human approves/declines through the same resume endpoint.
 * - `requirePermit(ctx, request)` is what the gated tools call. There is
 *   NO path that executes a consequential action without a permit
 *   decision of 'approved': no gate in the context means the call throws
 *   instead of running.
 *
 * DESIGN ONLY. This does NOT call the gate, does NOT hold keys, and does
 * NOT touch the Tether worker. Live gate wiring — where the approval
 * decision comes from a real Tether permit instead of a human tap — is a
 * later step that needs Seth's explicit go-word and the safe-word
 * protocol, and it is NOT part of this build.
 *
 * A denial is information, not a stop: when a permit is declined the
 * agent records the denial in the daily log and picks the next task.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { WORKSPACE_DIR } from './workspace.js';
import { appendDailyLog } from '../memory/blocks.js';
import { setRunStatus } from '../workflows/runs.js';

/** Thrown when a chat turn hits the permit seam: nothing executed, decision pending. */
export class PermitSuspended extends Error {
  constructor(request, runId) {
    super(`Suspended for a permit: ${request.action} → ${request.target} (run ${runId}). No action was executed.`);
    this.name = 'PermitSuspended';
    this.request = request;
    this.runId = runId;
  }
}

function suspendedPath(runId) {
  return path.join(WORKSPACE_DIR, 'runs', runId, 'suspended.json');
}

function resumePath(runId) {
  return path.join(WORKSPACE_DIR, 'runs', runId, 'resume.json');
}

const RESUME_POLL_MS = 2000;

/** Read a pending resume decision, if a human has recorded one. */
export async function readResume(runId) {
  try {
    const raw = await fs.readFile(resumePath(runId), 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** Record a human's permit decision (the resume endpoint calls this). */
export async function recordResume(runId, decision, note = '') {
  const file = resumePath(runId);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const record = { decision, note, at: new Date().toISOString() };
  await fs.writeFile(file, JSON.stringify(record, null, 2), 'utf8');
  await appendDailyLog(
    `Permit ${decision} for run ${runId}${note ? ` — ${note}` : ''}.`,
  );
  return record;
}

/**
 * One gate per run. mode 'background' waits for the decision;
 * mode 'chat' throws PermitSuspended after recording the request.
 */
export function createPermitGate(runId, mode = 'chat') {
  async function request(req) {
    // A decision a human already recorded (via the resume endpoint)
    // answers this request without suspending again: consume it once,
    // so one approval covers exactly one action.
    const existing = await readResume(runId);
    if (existing) {
      await fs.rm(resumePath(runId), { force: true }).catch(() => {});
      await fs.rm(suspendedPath(runId), { force: true }).catch(() => {});
      setRunStatus(runId, 'working');
      await appendDailyLog(
        `Permit ${existing.decision} (recorded earlier) applied to: ${req.action} → ${req.target}.`,
      );
      return existing;
    }
    const request = {
      action: req.action,
      target: req.target,
      reason: req.reason,
      scope: req.scope,
      runId,
      requestedAt: new Date().toISOString(),
    };
    const file = suspendedPath(runId);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify(request, null, 2), 'utf8');
    setRunStatus(runId, 'suspended', { permit: request });
    await appendDailyLog(
      `Permit requested: ${request.action} → ${request.target} (scope: ${request.scope}). Run suspended for human approval.`,
    );

    if (mode === 'chat') {
      // The chat reply cannot wait out a human decision — the tunnel
      // cutoff kills it. Record the request and stop here; nothing runs.
      throw new PermitSuspended(request, runId);
    }

    // Background mode: wait for the human's decision, polling the
    // resume file. The run does nothing until the decision lands.
    for (;;) {
      const decision = await readResume(runId);
      if (decision) {
        await fs.rm(file, { force: true }).catch(() => {});
        setRunStatus(runId, 'working');
        return decision;
      }
      await new Promise(r => setTimeout(r, RESUME_POLL_MS));
    }
  }

  return { runId, mode, request };
}

/**
 * The call every permit-gated tool makes before it executes.
 * Returns 'approved' when the action may proceed. Returns 'declined'
 * (and does NOT execute) when the human declined. Throws
 * PermitSuspended in a chat turn, or when no gate exists at all —
 * a consequential action never runs without a permit decision.
 */
export async function requirePermit(ctx, request) {
  const gate = ctx?.permitGate;
  if (!gate) {
    throw new PermitSuspended(request, ctx?.runId ?? 'no-run');
  }
  const decision = await gate.request(request);
  if (decision.decision === 'approved') return 'approved';
  await appendDailyLog(
    `Permit DECLINED: ${request.action} → ${request.target}. Denial recorded; loop continues. Nothing was executed.`,
  );
  return 'declined';
}

/** The request-tether-permit tool shape, for the agent's tool list. */
export const requestTetherPermitTool = {
  name: 'request-tether-permit',
  description:
    'Request permission before ANY outside-world action: sending, executing, changing state, spending, or publishing. This suspends the run for human approval — the Tether permit seam. It does NOT call the gate and it does NOT grant anything by itself; approval comes from a human (in this build) and, later, from a real Tether permit. Never act outside the gate. If the request is declined, record the denial and continue with the next task.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', description: 'The outside-world action, in plain words — e.g. "send an email to X".' },
      target: { type: 'string', description: 'What the action touches — a person, a system, an account.' },
      reason: { type: 'string', description: 'Why this action, and why now.' },
      scope: { type: 'string', description: 'The exact bound: one action, one target, nothing more. No scope expansion.' },
    },
    required: ['action', 'target', 'reason', 'scope'],
  },
  /** The agent loop calls this; it suspends (chat) or waits (background). */
  async execute(input, ctx) {
    const decision = await requirePermit(ctx, input);
    // Reached only when approved (decline returns from requirePermit as
    // 'declined'; a chat suspension throws before here).
    if (decision === 'declined') {
      return {
        status: 'declined',
        action: input.action,
        scope: input.scope,
        note: 'Declined by the human. Nothing was executed. Record the denial and move on.',
      };
    }
    await appendDailyLog(
      `Permit approved for outside action: ${input.action} → ${input.target} (scope: ${input.scope})`,
    );
    return {
      status: 'approved-by-human',
      action: input.action,
      scope: input.scope,
      note: 'Scaffold seam only: approval came from a human, not a live Tether permit. Live gate wiring is a later, separately authorized step.',
    };
  },
};
