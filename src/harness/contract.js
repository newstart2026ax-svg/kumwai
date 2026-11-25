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

/** Render a contract as the short block the agent states before acting. */
export function formatContract(contract) {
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
export function checkDone(contract, evidence) {
  const met = [];
  const missing = [];
  for (const item of contract.doneWhen) {
    if (evidence[item] === true) met.push(item);
    else missing.push(item);
  }
  return { done: missing.length === 0, met, missing };
}
