/**
 * Kumwai — the Tether permit seam.
 *
 * THE BOUND (docs/kumwai-autonomy.md): every action that touches the
 * outside world — send, execute, change state, spend, publish — requires
 * a Tether permit, judged by the gate. Internal work (read, think, draft)
 * needs no permit. The loop can never grant itself a permit.
 *
 * HOW THIS SCAFFOLD IMPLEMENTS IT:
 * The tool below is declared with `requireApproval: true`. In Mastra that
 * means the agent run SUSPENDS before the tool executes, and only a human
 * calling approveToolCall() lets it proceed — declineToolCall() stops it.
 * That human approval step IS the permit seam in this scaffold.
 *
 * DESIGN ONLY. This tool does NOT call the gate, does NOT hold keys, and
 * does NOT touch ~/workspace/tether-worker/. Live gate wiring — where the
 * approval decision comes from a real Tether permit instead of a human
 * tap — is a later step that needs Seth's explicit go-word and the
 * safe-word protocol, and it is NOT part of this build.
 *
 * A denial is information, not a stop: when a permit is declined the agent
 * records the denial in the daily log and picks the next task.
 */
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { appendDailyLog } from '../memory/blocks.js';

export const requestTetherPermitTool = createTool({
  id: 'request-tether-permit',
  description:
    'Request permission before ANY outside-world action: sending, executing, changing state, spending, or publishing. This tool suspends the run for human approval — the Tether permit seam. It does NOT call the gate and it does NOT grant anything by itself; approval comes from a human (in this scaffold) and, later, from a real Tether permit. Never act outside the gate. If the request is declined, record the denial and continue with the next task.',
  inputSchema: z.object({
    action: z.string().describe('The outside-world action, in plain words — e.g. "send an email to X".'),
    target: z.string().describe('What the action touches — a person, a system, an account.'),
    reason: z.string().describe('Why this action, and why now.'),
    scope: z.string().describe('The exact bound: one action, one target, nothing more. No scope expansion.'),
  }),
  outputSchema: z.object({
    status: z.string(),
    action: z.string(),
    scope: z.string(),
    note: z.string(),
  }),
  // Mastra suspends the run here until a human approves or declines.
  requireApproval: true,
  execute: async input => {
    // This body runs ONLY after a human approved. It records the approval;
    // the calling workflow performs the action itself (a stub in this scaffold).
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
});
