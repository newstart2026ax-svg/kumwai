/**
 * Kumwai — harness: the task contract.
 *
 * Harness layer 1 (Nov 24, 2026 — "Harness, Loop, Graph"). Before the
 * agent acts on a multi-step task, the request turns into something with
 * a finish line:
 *
 *   goal     what we are doing, in plain words
 *   inputs   what it starts from
 *   output   what it produces
 *   done_when the exact conditions that mean "done"
 *
 * done_when is the important field. Without it the agent quietly solves
 * an easier version of the problem and calls it done. A task is done
 * only when every done_when item is met BY EVIDENCE — never because the
 * model says so. checkDone is deterministic: it compares the contract
 * against an evidence record, no model involved.
 */
import { z } from 'zod';

export const taskContractSchema = z.object({
  goal: z.string().min(1).describe('What we are doing, in plain words.'),
  inputs: z.array(z.string()).default([]).describe('What the task starts from.'),
  output: z.string().min(1).describe('What the task produces.'),
  doneWhen: z
    .array(z.string().min(1))
    .min(1)
    .describe('The finish line: one checkable condition per item.'),
});

export type TaskContract = z.infer<typeof taskContractSchema>;

/** Render a contract as the short block the agent states before acting. */
export function formatContract(contract: TaskContract): string {
  const lines = [
    `goal: ${contract.goal}`,
    `inputs: ${contract.inputs.length > 0 ? contract.inputs.join(', ') : 'none stated'}`,
    `output: ${contract.output}`,
    'done_when:',
    ...contract.doneWhen.map(d => `  - ${d}`),
  ];
  return lines.join('\n');
}

/**
 * Deterministic done check: evidence maps each done_when item to true
 * (met, with evidence behind it) or false/absent (not met). No model
 * judgement — a missing item is a missing item.
 */
export function checkDone(
  contract: TaskContract,
  evidence: Record<string, boolean>,
): { done: boolean; met: string[]; missing: string[] } {
  const met: string[] = [];
  const missing: string[] = [];
  for (const item of contract.doneWhen) {
    if (evidence[item] === true) met.push(item);
    else missing.push(item);
  }
  return { done: missing.length === 0, met, missing };
}
