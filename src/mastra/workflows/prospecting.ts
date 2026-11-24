/**
 * Kumwai — prospecting workflow (graph layer, Nov 24, 2026).
 *
 * The two independent prospecting jobs — breach watch and prospect
 * hunting — do not depend on each other, so they run as PARALLEL nodes
 * in one workflow instead of one long sequential agent turn:
 *
 *   setup
 *     → breach-watch ─┐
 *     → prospect-hunt ─┴→ merge → (brief frozen)
 *
 * Each node is a bounded job with its own agent call on its own
 * thread: four agents sharing one context aren't a team, they're one
 * agent with four personalities. A node that fails does not fail the
 * other one, and a failure re-runs only the failed node — the merge
 * step reads a frozen brief (resumeFrom) and reuses any node that
 * already passed, so passed work is never redone.
 *
 * Freeze rule: once a node passes its gate, its output is read-only.
 * The brief carries frozen markers per node; a later run with
 * resumeFrom pointing at the brief reuses the passed nodes and only
 * re-runs the ones that failed or are missing. The merge gate is
 * deterministic: a node's output must carry its required field labels
 * (Company / Numbers / Agent action, or Name / Proof / CISO) or it is
 * marked needs-review, not passed — and a needs-review node is never
 * frozen.
 *
 * This workflow researches only. It writes a brief to workspace/ and
 * logs the run — internal work. It never sends, publishes, or drafts
 * outreach for sending; drafts are for Seth's approval, in chat.
 */
import { createStep, createWorkflow } from '@mastra/core/workflows';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { openRun, closeRun, recordTried, recordDeadEnd } from '../harness/progress.js';
import { startTrace, traceEvent } from '../harness/trace.js';
import { checkDone, formatContract, type TaskContract } from '../harness/contract.js';
import { splitBlocks, writeResult } from '../harness/result.js';
import { formatCheckFeedback, failCheck } from '../harness/check.js';
import { WORKSPACE_DIR, resolveInWorkspace } from '../tools/workspace.js';

const prospectingInput = z.object({
  vertical: z
    .string()
    .min(1)
    .describe('Regulated vertical: healthcare, banking, legal, or defense.'),
  huntQuery: z.string().optional().describe('Prospect-hunt focus, e.g. "large hospital systems".'),
  breachQuery: z.string().optional().describe('Breach-watch focus, e.g. "healthcare data breach".'),
  resumeFrom: z
    .string()
    .optional()
    .describe('Path to a frozen brief (workspace-relative) whose passed nodes are reused, not re-run.'),
});

const branchOutputSchema = z.object({
  runId: z.string(),
  vertical: z.string(),
  status: z.enum(['ok', 'frozen', 'needs-review', 'failed']),
  summary: z.string(),
  detail: z.string(),
});

type BranchOutput = z.infer<typeof branchOutputSchema>;

const PROSPECTING_CONTRACT: TaskContract = {
  goal: 'One prospecting pass: the newest breach and three qualified prospects for one vertical.',
  inputs: ['vertical', 'optional hunt/breach focus'],
  output: 'a frozen brief in workspace/prospecting/ with both nodes\' results',
  doneWhen: [
    'breach-watch node produced company, what happened, numbers, and the agent action Tether would have held',
    'prospect-hunt node produced 3 prospects, each with name, proof of agents in production, and CISO where public',
    'brief written to workspace/prospecting/ with passed nodes frozen',
  ],
};

/** The labels a node's output must carry to pass its gate — deterministic, no model judgement. */
const BREACH_LABELS = ['Company:', 'What happened:', 'Numbers:', 'Agent action'];
const HUNT_LABELS = ['Name:', 'Proof:', 'CISO:'];

function missingLabels(text: string, labels: string[]): string[] {
  const lower = text.toLowerCase();
  return labels.filter(l => !lower.includes(l.toLowerCase()));
}

function briefFilePath(vertical: string, date = new Date()): string {
  const slug = vertical.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const day = date.toISOString().slice(0, 10);
  return path.join(WORKSPACE_DIR, 'prospecting', `${day}-${slug || 'general'}.md`);
}

/**
 * Read one frozen node out of a brief. Returns the node's output when
 * the brief carries it with status:passed, otherwise null — an
 * unparseable or non-passed node is re-run, never trusted.
 */
export async function loadFrozenNode(briefPath: string, nodeId: string): Promise<string | null> {
  const resolved = resolveInWorkspace(briefPath);
  if (!resolved) return null;
  try {
    const content = await fs.readFile(resolved, 'utf8');
    const re = new RegExp(
      `<!-- node:${nodeId} status:passed -->([\\s\\S]*?)<!-- /node:${nodeId} -->`,
    );
    const m = content.match(re);
    return m ? m[1].trim() : null;
  } catch {
    return null;
  }
}

function nodeBlock(nodeId: string, status: string, body: string): string {
  return `<!-- node:${nodeId} status:${status} -->\n${body}\n<!-- /node:${nodeId} -->`;
}

const setupStep = createStep({
  id: 'setup',
  description: 'Open the run state and start the trace under the workflow run id.',
  inputSchema: prospectingInput,
  outputSchema: prospectingInput.extend({ runId: z.string() }),
  // The run id comes from the step context — it is Mastra's run id,
  // the same id start-async returns and the chat polls. The PROGRESS
  // entry, the trace, and result.md all file under it, so "is run X
  // done?" always resolves to the same files.
  execute: async ({ inputData, runId }) => {
    await openRun(runId, `Prospecting pass — ${inputData.vertical}`, PROSPECTING_CONTRACT);
    await startTrace(runId, `Prospecting pass — ${inputData.vertical}`, PROSPECTING_CONTRACT);
    await traceEvent(runId, 'context-loaded', {
      what: 'ICP block + prospecting prompts',
      vertical: inputData.vertical,
      resumeFrom: inputData.resumeFrom ?? null,
    });
    return { ...inputData, runId };
  },
});

function makeBranchStep(
  nodeId: 'breach-watch' | 'prospect-hunt',
  labels: string[],
  promptFor: (input: {
    vertical: string;
    huntQuery?: string;
    breachQuery?: string;
  }) => string,
) {
  return createStep({
    id: nodeId,
    description: `Graph node: ${nodeId}. Own agent call, own thread, own context.`,
    inputSchema: prospectingInput.extend({ runId: z.string() }),
    outputSchema: branchOutputSchema,
    execute: async ({ inputData }) => {
      const runId = inputData.runId;
      // Freeze: a passed node in the resume brief is reused, never re-run.
      if (inputData.resumeFrom) {
        const frozen = await loadFrozenNode(inputData.resumeFrom, nodeId);
        if (frozen) {
          await traceEvent(runId, 'node-passed', { node: nodeId, reused: 'frozen' });
          return {
            runId,
            vertical: inputData.vertical,
            status: 'frozen' as const,
            summary: frozen,
            detail: `Reused frozen ${nodeId} output from ${inputData.resumeFrom}.`,
          };
        }
      }
      try {
        const { kumwaiAgent } = await import('../agents/kumwai.js');
        const prompt = promptFor(inputData);
        const res = await kumwaiAgent.generate(prompt, {
          memory: { thread: `prospecting-${nodeId}-${runId}`, resource: 'seth' },
        });
        const text = (res.text ?? '').trim();
        const missing = missingLabels(text, labels);
        if (missing.length > 0) {
          const check = failCheck(
            `${nodeId}-gate`,
            `Output carries: ${labels.join(' ')}`,
            `Missing: ${missing.join(', ')}`,
            'Re-run this node only; do not freeze its output.',
            `First missing label: ${missing[0]}`,
          );
          await traceEvent(runId, 'check', {
            check: `${nodeId}-gate`,
            passed: false,
            expected: check.expected,
            saw: check.saw,
          });
          await recordDeadEnd(runId, `${nodeId} output missing labels: ${missing.join(', ')}`);
          return {
            runId,
            vertical: inputData.vertical,
            status: 'needs-review' as const,
            summary: text,
            detail: formatCheckFeedback(check),
          };
        }
        await traceEvent(runId, 'node-passed', { node: nodeId, labels: labels.length });
        return {
          runId,
          vertical: inputData.vertical,
          status: 'ok' as const,
          summary: text,
          detail: `${nodeId} passed its gate (${labels.length} required labels present).`,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await traceEvent(runId, 'run-stopped', { where: nodeId, why: `failed: ${message}` });
        await recordDeadEnd(runId, `${nodeId} failed: ${message}`);
        return {
          runId,
          vertical: inputData.vertical,
          status: 'failed' as const,
          summary: '',
          detail: `FAILED ${nodeId}\nEXPECTED a structured ${nodeId} result\nSAW ${message}\nNEXT Re-run this node only.`,
        };
      }
    },
  });
}

const breachWatchStep = makeBranchStep('breach-watch', BREACH_LABELS, input => {
  const focus = input.breachQuery ?? `newest ${input.vertical} data breach from the last 3 days`;
  return [
    'Research node — breach watch. Do NOT write files. Do NOT call learn-from-chats. Return only the structured result below.',
    '',
    'Contract:',
    `goal: find ${focus}`,
    'output: one breach, structured',
    'done_when:',
    '  - Company: named',
    '  - What happened: one line, from the company\'s own statement',
    '  - Numbers: the hard figures, from the company\'s own statement',
    '  - Agent action: the exact agent action Tether would have held',
    '',
    'Search the web, verify every figure against the source page before you write it down.',
    'Return exactly these lines:',
    'Company:',
    'What happened:',
    'Numbers:',
    'Agent action Tether would have held:',
  ].join('\n');
});

const prospectHuntStep = makeBranchStep('prospect-hunt', HUNT_LABELS, input => {
  const focus = input.huntQuery ?? `large ${input.vertical} organizations running AI agents in production`;
  return [
    'Research node — prospect hunt. Do NOT write files. Do NOT call learn-from-chats. Return only the structured result below.',
    '',
    'Contract:',
    `goal: find 3 prospects — ${focus}`,
    'output: three prospects, structured',
    'done_when:',
    '  - each prospect has Name, Proof of agents in production (with a source), and CISO where public',
    '  - mid-size/large/enterprise only, regulated industry, no one already in BankGate or Blitzrig outreach',
    '',
    'Search the web and the ICP block in memory first. Verify every fact against its source page.',
    'Return three blocks, each exactly:',
    'Name:',
    'Proof:',
    'CISO:',
  ].join('\n');
});

const mergeStep = createStep({
  id: 'merge',
  description: 'Merge the two nodes into one brief, freeze what passed, close the run.',
  inputSchema: z.object({
    'breach-watch': branchOutputSchema,
    'prospect-hunt': branchOutputSchema,
  }),
  outputSchema: z.object({
    briefPath: z.string(),
    nodes: z.object({
      breachWatch: z.string(),
      prospectHunt: z.string(),
    }),
    done: z.boolean(),
    detail: z.string(),
    blocks: z.array(z.string()),
    resultPath: z.string(),
  }),
  execute: async ({ inputData }) => {
    const breach = inputData['breach-watch'];
    const hunt = inputData['prospect-hunt'];
    const runId = breach.runId;
    const vertical = breach.vertical;
    const file = briefFilePath(vertical);
    const passed = (b: BranchOutput) => b.status === 'ok' || b.status === 'frozen';

    const evidence: Record<string, boolean> = {
      'breach-watch node produced company, what happened, numbers, and the agent action Tether would have held': passed(breach),
      'prospect-hunt node produced 3 prospects, each with name, proof of agents in production, and CISO where public': passed(hunt),
      'brief written to workspace/prospecting/ with passed nodes frozen': true,
    };
    const done = checkDone(PROSPECTING_CONTRACT, evidence);
    await recordTried(runId, 'merge nodes into brief', done.done ? 'contract met' : `missing: ${done.missing.join('; ')}`);

    const brief = [
      `# Prospecting brief — ${vertical} — ${new Date().toISOString().slice(0, 10)}`,
      '',
      '<!-- FROZEN — a passed node\'s output below is read-only. A later run reuses it (resumeFrom) and re-runs only the failed node, never the whole workflow. -->',
      '',
      'Contract:',
      formatContract(PROSPECTING_CONTRACT),
      '',
      `## Breach watch — ${breach.status}`,
      nodeBlock('breach-watch', passed(breach) ? 'passed' : 'failed', breach.summary || breach.detail),
      '',
      `## Prospect hunt — ${hunt.status}`,
      nodeBlock('prospect-hunt', passed(hunt) ? 'passed' : 'failed', hunt.summary || hunt.detail),
      '',
      done.done
        ? 'Contract met: both nodes passed.'
        : `Contract NOT met — missing: ${done.missing.join('; ')}. Re-run only the failed node with resumeFrom pointing at this brief.`,
      '',
    ].join('\n');

    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, brief, 'utf8');
    // Archive the same answer in short blocks, so the chat can render
    // it from the run output without blocking on the ~100s cutoff — and
    // so it survives any timeout on disk.
    const blocks = splitBlocks(
      [breach.summary || breach.detail, hunt.summary || hunt.detail]
        .filter(Boolean)
        .join('\n\n'),
    );
    const resultPath = await writeResult(runId, {
      workflow: 'prospecting-workflow',
      status: done.done ? 'done' : 'partial',
      blocks,
      detail: done.done ? 'Brief frozen.' : `A node needs review: ${done.missing.join('; ')}`,
    });
    await traceEvent(runId, 'run-stopped', {
      where: 'merge',
      why: done.done ? 'done' : 'partial — a node needs review',
      briefPath: file,
      resultPath,
      blocks: blocks.length,
    });
    await closeRun(
      runId,
      done.done ? 'done' : 'partial',
      `Brief: ${file}. Breach watch: ${breach.status}. Prospect hunt: ${hunt.status}.`,
    );
    return {
      briefPath: file,
      nodes: { breachWatch: breach.status, prospectHunt: hunt.status },
      done: done.done,
      detail: done.done
        ? `Brief frozen at ${file}.`
        : `Brief written at ${file} with a node needing review: ${done.missing.join('; ')}`,
      blocks,
      resultPath,
    };
  },
});

export const prospectingWorkflow = createWorkflow({
  id: 'prospecting-workflow',
  description:
    'One prospecting pass as a graph: breach-watch and prospect-hunt run as parallel nodes with their own contexts, then merge into a frozen brief. Passed nodes are read-only; a failure re-runs only the failed node (resumeFrom). Research only — never sends or drafts outreach.',
  inputSchema: prospectingInput,
  outputSchema: z.object({
    briefPath: z.string(),
    nodes: z.object({
      breachWatch: z.string(),
      prospectHunt: z.string(),
    }),
    done: z.boolean(),
    detail: z.string(),
    blocks: z.array(z.string()),
    resultPath: z.string(),
  }),
})
  .then(setupStep)
  .parallel([breachWatchStep, prospectHuntStep])
  .then(mergeStep)
  .commit();
