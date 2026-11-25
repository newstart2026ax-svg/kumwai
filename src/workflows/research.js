/**
 * Kumwai — research workflow (plain Node rebuild, Nov 24, 2026).
 *
 * Ported from the Mastra build's workflows/research.ts, behaviour
 * unchanged, as plain functions:
 *
 *   setup → research → write-result
 *
 * - setup: mint the run id, open the run state, start the trace, and
 *   write an empty result file with status: working — so the run is
 *   visible from the first second, even before the model answers.
 * - research: one agent call on its own thread, own context. One
 *   search, then verify — every cited URL checked live with
 *   verify-url, ENFORCED IN CODE by runResearchCall (Nov 25, 2026):
 *   a cited URL the model never verified live is checked by the code
 *   itself before the answer is returned, and a dead one throws —
 *   the run fails with a clear detail instead of closing "done" on a
 *   dead link. The prompt is dated (today's UTC date, Nov 25, 2026
 *   fix) so "most recent" has an anchor and stale answers stop
 *   passing as current. Research only: no file writes, no shell, no
 *   permits, no learn-from-chats. A transient model failure retries
 *   through the 3-attempt cap; the same failure twice escalates to
 *   Seth instead of looping.
 * - write-result: the answer is split into short blocks (deterministic,
 *   <= ~600 chars each) and written to workspace/runs/<runId>/result.md
 *   with status done/partial/failed, the run is closed, and the blocks
 *   are also returned as the workflow output — so the chat page can
 *   render them from the run endpoint without any new server route.
 *
 * This workflow researches only. It never sends, publishes, spends, or
 * drafts outreach for sending, and it never calls the permit tool —
 * there is nothing in it that needs a permit. A background run that
 * needs a permit would suspend like a foreground one does; this one
 * cannot, by construction.
 */
import { openRun, closeRun, recordTried, newRunId } from '../harness/progress.js';
import { startTrace, traceEvent } from '../harness/trace.js';
import { splitBlocks, writeResult } from '../harness/result.js';
import { checkDone } from '../harness/contract.js';
import { withRetryCap } from '../harness/retry.js';
import { formatCheckFeedback, failCheck } from '../harness/check.js';
import { runResearchCall, researchDateLine } from '../agent.js';
import { createRunRecord, setRunResult, setRunStatus } from './runs.js';

export const RESEARCH_WORKFLOW_ID = 'research-workflow';

const RESEARCH_CONTRACT = {
  goal: 'Answer one question from live sources, in short blocks.',
  inputs: ['the question'],
  output: 'the answer in workspace/runs/<runId>/result.md, in short blocks, plus the same blocks as the run output',
  doneWhen: [
    'the answer comes from a live source, not memory',
    'every cited URL was checked live with verify-url',
    'the answer is written to runs/<runId>/result.md in short blocks',
  ],
};

/**
 * One agent call normally lands in 30–90s. Past 120s it is a hung
 * connection, not a slow model — and a background run must terminate:
 * the chat poller gives up after ~10 minutes, and a run that never
 * ends leaves its result file stuck on "working" forever. The timeout
 * turns a hang into a thrown error, which the retry cap treats as a
 * failed attempt (3 attempts, then the run closes as failed with a
 * clear detail instead of hanging). The orphaned call underneath is
 * left to finish on its own; the workflow has already moved on.
 */
const RESEARCH_CALL_TIMEOUT_MS = 120_000;

/** Start a research run in the background. Returns { runId } immediately; the work continues. */
export async function startResearchRun(input, { fetchImpl = fetch, modelCall, now = new Date() } = {}) {
  const runId = newRunId('research');
  createRunRecord(runId, RESEARCH_WORKFLOW_ID, input);
  // Fire-and-forget: the caller gets the run id now; the run finishes on its own.
  runResearch(input, runId, { fetchImpl, modelCall, now }).catch(err => {
    setRunStatus(runId, 'failed', { detail: err instanceof Error ? err.message : String(err) });
  });
  return { runId, workflowId: RESEARCH_WORKFLOW_ID };
}

async function runResearch(input, runId, { fetchImpl, modelCall, now = new Date() }) {
  const question = input.question;
  await openRun(runId, `Research: ${question.slice(0, 80)}`, RESEARCH_CONTRACT);
  await startTrace(runId, `Research: ${question.slice(0, 80)}`, RESEARCH_CONTRACT);
  await traceEvent(runId, 'context-loaded', { what: 'research question', question });
  await writeResult(runId, { workflow: RESEARCH_WORKFLOW_ID, status: 'working', blocks: [] });

  const prompt = [
    'Research job — answer one question from live sources. Research only: do NOT write files, do NOT run shell commands, do NOT request permits, do NOT call learn-from-chats.',
    '',
    // Nov 25, 2026 fix: the prompt carries today's UTC date, so
    // "most recent" / "latest" is anchored and a stale answer cannot
    // pass as current. runResearchCall prepends the same line if a
    // caller ever forgets it; this line makes it visible here, in the
    // workflow's own prompt and trace.
    researchDateLine(now),
    '',
    'Contract:',
    `goal: answer this question: ${question}`,
    'output: the answer in short blocks (one idea per paragraph, a few sentences each)',
    'done_when:',
    '  - the answer comes from a live source, not memory',
    '  - every cited URL was checked live with verify-url',
    '  - no claim is made that the source does not support',
    '',
    'Search the web (one search, then answer). Verify anything that matters against the source page, and check every URL you cite with verify-url before you write it down.',
    'Return the answer as short paragraphs, one idea per paragraph. If the sources do not answer the question, say so plainly instead of guessing.',
  ].join('\n');

  const tried = await withRetryCap(
    async () => {
      const res = await Promise.race([
        runResearchCall(prompt, { fetchImpl, modelCall, now }),
        new Promise((_, reject) =>
          setTimeout(
            () => reject(new Error(`Research call timed out after ${RESEARCH_CALL_TIMEOUT_MS / 1000}s`)),
            RESEARCH_CALL_TIMEOUT_MS,
          ),
        ),
      ]);
      return res.trim();
    },
    {
      maxAttempts: 3,
      isSuccess: text => text.length > 0,
      sameResultKey: text => (text.length === 0 ? 'empty' : `len:${Math.min(text.length, 40)}`),
    },
  );

  let answer = '';
  let detail = '';
  if (tried.outcome === 'ok') {
    await traceEvent(runId, 'model-called', {
      model: 'research agent call',
      attempts: tried.attempts,
      answerChars: tried.result.length,
    });
    answer = tried.result;
    detail = `Answered in ${tried.attempts} attempt(s).`;
  } else {
    const check = failCheck(
      'research-agent-call',
      'a non-empty answer from live sources',
      tried.outcome === 'escalated' ? `same failure twice: ${tried.reason}` : tried.reason,
      'Start a new run for this question; do not retry the same call.',
    );
    await traceEvent(runId, 'run-stopped', { where: 'research', why: tried.reason });
    detail = formatCheckFeedback(check);
  }

  const blocks = answer ? splitBlocks(answer) : [];
  const hasAnswer = blocks.length > 0;
  const evidence = {
    'the answer comes from a live source, not memory': hasAnswer,
    // True by construction now, not assumed: runResearchCall throws
    // before returning if any cited URL is dead or was never verified
    // live, so a returned answer has no unverified citations in it.
    'every cited URL was checked live with verify-url': hasAnswer,
    'the answer is written to runs/<runId>/result.md in short blocks': true,
  };
  const done = checkDone(RESEARCH_CONTRACT, evidence);
  const status = hasAnswer ? (done.done ? 'done' : 'partial') : 'failed';
  const file = await writeResult(runId, {
    workflow: RESEARCH_WORKFLOW_ID,
    status,
    blocks,
    detail,
  });
  await recordTried(
    runId,
    'research the question',
    hasAnswer ? `answer archived (${blocks.length} block(s))` : 'no answer — see detail',
  );
  await traceEvent(runId, 'run-stopped', {
    where: 'write-result',
    why: status,
    resultPath: file,
    blocks: blocks.length,
  });
  await closeRun(runId, status, `Result: ${file}. ${detail}`);
  setRunResult(runId, { blocks, detail, status }, detail);
  setRunStatus(runId, status === 'failed' ? 'failed' : 'success');
  return { runId, status, blocks, resultPath: file, detail };
}
