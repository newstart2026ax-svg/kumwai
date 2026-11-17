/**
 * Kumwai — outside-action workflow.
 *
 * The shape of every outside-world action, enforced as a workflow:
 *
 *   1. draft-action   — write down exactly what will happen, to whom, in what scope.
 *   2. await-permit    — SUSPEND. A human resumes with approve/decline.
 *                        This is the Tether permit seam in workflow form.
 *   3. perform-action  — STUB. Records the approved action. Performs nothing
 *                        live in this scaffold — there are no live side
 *                        effects here by design.
 *   4. record-outcome  — the outcome goes into the daily log, approved or not.
 *
 * A denial is information, not a stop: the workflow ends with
 * outcome "declined", the denial is logged, and the loop picks the next task.
 *
 * Live execution wiring (actually sending/executing through a real Tether
 * permit) is a later, separately authorized step — NOT this build.
 */
import { createStep, createWorkflow } from '@mastra/core/workflows';
import { z } from 'zod';
import { appendDailyLog } from '../memory/blocks.js';

const actionInput = z.object({
  action: z.string().describe('The outside-world action, in plain words.'),
  target: z.string().describe('What the action touches.'),
  reason: z.string().describe('Why this action, and why now.'),
  scope: z.string().describe('The exact bound: one action, one target, nothing more.'),
});

const draftActionStep = createStep({
  id: 'draft-action',
  description: 'Write down exactly what will happen, to whom, in what scope — before anything moves.',
  inputSchema: actionInput,
  outputSchema: actionInput,
  execute: async ({ inputData }) => {
    await appendDailyLog(
      `Outside action drafted: ${inputData.action} → ${inputData.target} (scope: ${inputData.scope})`,
    );
    return inputData;
  },
});

const awaitPermitStep = createStep({
  id: 'await-permit',
  description: 'Suspend until a human approves or declines. The Tether permit seam.',
  inputSchema: actionInput,
  outputSchema: actionInput.extend({
    permit: z.enum(['approved', 'declined']),
    permitNote: z.string(),
  }),
  suspendSchema: z.object({
    reason: z.string(),
    action: z.string(),
    target: z.string(),
    scope: z.string(),
  }),
  resumeSchema: z.object({
    decision: z.enum(['approved', 'declined']),
    note: z.string().default(''),
  }),
  execute: async ({ inputData, resumeData, suspend }) => {
    if (!resumeData) {
      return await suspend({
        reason: 'Outside-world action needs a permit before it executes.',
        action: inputData.action,
        target: inputData.target,
        scope: inputData.scope,
      });
    }
    return {
      ...inputData,
      permit: resumeData.decision,
      permitNote: resumeData.note,
    };
  },
});

const performActionStep = createStep({
  id: 'perform-action',
  description: 'STUB — performs nothing live. Records the approved action as performed-in-scaffold.',
  inputSchema: actionInput.extend({
    permit: z.enum(['approved', 'declined']),
    permitNote: z.string(),
  }),
  outputSchema: z.object({
    outcome: z.enum(['performed-stub', 'declined']),
    detail: z.string(),
  }),
  execute: async ({ inputData }) => {
    if (inputData.permit === 'declined') {
      await appendDailyLog(
        `Outside action DECLINED at the permit step: ${inputData.action} → ${inputData.target}. Denial recorded; loop continues.`,
      );
      return {
        outcome: 'declined' as const,
        detail: `Declined: ${inputData.permitNote || 'no reason given'}. Nothing was executed.`,
      };
    }
    await appendDailyLog(
      `Outside action approved and recorded (STUB — no live side effect in this scaffold): ${inputData.action} → ${inputData.target}.`,
    );
    return {
      outcome: 'performed-stub' as const,
      detail:
        'Approved and recorded. This scaffold performs no live side effects — live execution wiring is a later, separately authorized step.',
    };
  },
});

const recordOutcomeStep = createStep({
  id: 'record-outcome',
  description: 'Log the outcome so the loop and the memory both know what happened.',
  inputSchema: z.object({
    outcome: z.enum(['performed-stub', 'declined']),
    detail: z.string(),
  }),
  outputSchema: z.object({
    outcome: z.enum(['performed-stub', 'declined']),
    detail: z.string(),
  }),
  execute: async ({ inputData }) => {
    await appendDailyLog(`Outside-action workflow finished: ${inputData.outcome} — ${inputData.detail}`);
    return inputData;
  },
});

export const outsideActionWorkflow = createWorkflow({
  id: 'outside-action-workflow',
  description:
    'Every outside-world action goes through this: draft it, suspend for a permit, perform it (stub), record the outcome. No permit, no execution.',
  inputSchema: actionInput,
  outputSchema: z.object({
    outcome: z.enum(['performed-stub', 'declined']),
    detail: z.string(),
  }),
})
  .then(draftActionStep)
  .then(awaitPermitStep)
  .then(performActionStep)
  .then(recordOutcomeStep)
  .commit();
