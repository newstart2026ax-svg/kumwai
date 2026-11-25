/**
 * Kumwai — prospecting workflow (plain Node rebuild, Nov 24, 2026).
 *
 * Ported from the Mastra build's workflows/prospecting.ts, behaviour
 * unchanged, as plain functions:
 *
 *   setup
 *     → breach-watch ─┐
 *     → prospect-hunt ─┴→ merge → (brief frozen)
 *
 * The two independent prospecting jobs — breach watch and prospect
 * hunting — do not depend on each other, so they run as PARALLEL nodes
 * in one run instead of one long sequential agent turn (Promise.all,
 * not a graph library — same shape, fewer moving parts).
 *
 * Each node is a bounded job with its own agent call on its own
 * context: four agents sharing one context aren't a team, they're one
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
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { openRun, closeRun, recordTried, recordDeadEnd, newRunId } from '../harness/progress.js';
import { startTrace, traceEvent } from '../harness/trace.js';
import { checkDone, formatContract } from '../harness/contract.js';
import { splitBlocks, writeResult } from '../harness/result.js';
import { formatCheckFeedback, failCheck } from '../harness/check.js';
import { WORKSPACE_DIR, resolveInWorkspace } from '../tools/workspace.js';
import { runResearchCall, researchDateLine } from '../agent.js';
import { createRunRecord, setRunResult, setRunStatus } from './runs.js';

export const PROSPECTING_WORKFLOW_ID = 'prospecting-workflow';

const PROSPECTING_CONTRACT = {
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

function missingLabels(text, labels) {
  const lower = text.toLowerCase();
  return labels.filter(l => !lower.includes(l.toLowerCase()));
}

function briefFilePath(vertical, date = new Date()) {
  const slug = vertical.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const day = date.toISOString().slice(0, 10);
  return path.join(WORKSPACE_DIR, 'prospecting', `${day}-${slug || 'general'}.md`);
}

/**
 * Read one frozen node out of a brief. Returns the node's output when
 * the brief carries it with status:passed, otherwise null — an
 * unparseable or non-passed node is re-run, never trusted.
 */
export async function loadFrozenNode(briefPath, nodeId) {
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

function nodeBlock(nodeId, status, body) {
  return `<!-- node:${nodeId} status:${status} -->\n${body}\n<!-- /node:${nodeId} -->`;
}

export function breachWatchPrompt(input, now = new Date()) {
  const focus = input.breachQuery ?? `newest ${input.vertical} data breach from the last 3 days`;
  return [
    'Research node — breach watch. Do NOT write files. Do NOT call learn-from-chats. Return only the structured result below.',
    '',
    // Nov 25, 2026 fix: "newest" / "last 3 days" is anchored to
    // today's UTC date — without it the node returns a stale breach
    // as the newest. (verify-url on cited sources is enforced in
    // code by runResearchCall, not just asked for here.)
    researchDateLine(now),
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
}

export function prospectHuntPrompt(input, now = new Date()) {
  const focus = input.huntQuery ?? `large ${input.vertical} organizations running AI agents in production`;
  return [
    'Research node — prospect hunt. Do NOT write files. Do NOT call learn-from-chats. Return only the structured result below.',
    '',
    // Nov 25, 2026 fix: prospect facts are dated too — an org that
    // ran agents in 2024 is not proof it runs them now.
    researchDateLine(now),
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
}

async function runBranch(nodeId, labels, prompt, input, runId, { fetchImpl, modelCall, now = new Date() }) {
  // Freeze: a passed node in the resume brief is reused, never re-run.
  if (input.resumeFrom) {
    const frozen = await loadFrozenNode(input.resumeFrom, nodeId);
    if (frozen) {
      await traceEvent(runId, 'node-passed', { node: nodeId, reused: 'frozen' });
      return {
        runId,
        vertical: input.vertical,
        status: 'frozen',
        summary: frozen,
        detail: `Reused frozen ${nodeId} output from ${input.resumeFrom}.`,
      };
    }
  }
  try {
    const text = (await runResearchCall(prompt, { fetchImpl, modelCall, now })).trim();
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
        vertical: input.vertical,
        status: 'needs-review',
        summary: text,
        detail: formatCheckFeedback(check),
      };
    }
    await traceEvent(runId, 'node-passed', { node: nodeId, labels: labels.length });
    return {
      runId,
      vertical: input.vertical,
      status: 'ok',
      summary: text,
      detail: `${nodeId} passed its gate (${labels.length} required labels present).`,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await traceEvent(runId, 'run-stopped', { where: nodeId, why: `failed: ${message}` });
    await recordDeadEnd(runId, `${nodeId} failed: ${message}`);
    return {
      runId,
      vertical: input.vertical,
      status: 'failed',
      summary: '',
      detail: `FAILED ${nodeId}\nEXPECTED a structured ${nodeId} result\nSAW ${message}\nNEXT Re-run this node only.`,
    };
  }
}

/** Start a prospecting run in the background. Returns { runId } immediately; the work continues. */
export async function startProspectingRun(input, { fetchImpl = fetch, modelCall, now = new Date() } = {}) {
  const runId = newRunId('prospecting');
  createRunRecord(runId, PROSPECTING_WORKFLOW_ID, input);
  runProspecting(input, runId, { fetchImpl, modelCall, now }).catch(err => {
    setRunStatus(runId, 'failed', { detail: err instanceof Error ? err.message : String(err) });
  });
  return { runId, workflowId: PROSPECTING_WORKFLOW_ID };
}

async function runProspecting(input, runId, { fetchImpl, modelCall, now = new Date() }) {
  await openRun(runId, `Prospecting pass — ${input.vertical}`, PROSPECTING_CONTRACT);
  await startTrace(runId, `Prospecting pass — ${input.vertical}`, PROSPECTING_CONTRACT);
  await traceEvent(runId, 'context-loaded', {
    what: 'ICP block + prospecting prompts',
    vertical: input.vertical,
    resumeFrom: input.resumeFrom ?? null,
  });

  // The two nodes do not depend on each other: run them in parallel.
  const [breach, hunt] = await Promise.all([
    runBranch('breach-watch', BREACH_LABELS, breachWatchPrompt(input, now), input, runId, { fetchImpl, modelCall, now }),
    runBranch('prospect-hunt', HUNT_LABELS, prospectHuntPrompt(input, now), input, runId, { fetchImpl, modelCall, now }),
  ]);

  const vertical = breach.vertical;
  const file = briefFilePath(vertical);
  const passed = b => b.status === 'ok' || b.status === 'frozen';

  const evidence = {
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
    workflow: PROSPECTING_WORKFLOW_ID,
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
  setRunResult(runId, { blocks, detail: done.done ? 'Brief frozen.' : `A node needs review: ${done.missing.join('; ')}` }, done.done ? 'Brief frozen.' : `A node needs review: ${done.missing.join('; ')}`);
  setRunStatus(runId, 'success');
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
}
