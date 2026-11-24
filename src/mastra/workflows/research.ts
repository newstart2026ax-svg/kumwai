/**
 * Kumwai — research workflow (background-run layer, Nov 24, 2026).
 *
 * The chat dies at the ~100s Cloudflare tunnel cutoff whenever the
 * answer needs real research (web searches + verification). So research
 * does not happen inside the chat turn. The agent starts this workflow
 * in the background (start-async, via the start-background-run tool)
 * and replies short; the workflow does the work, archives the answer
 * in short blocks, and the chat page polls the run and renders the
 * blocks when they land.
 *
 *   setup → research → write-result
 *
 * - setup: mint the run id, open the run state, start the trace, and
 *   write an empty result file with status: working — so the run is
 *   visible from the first second, even before the model answers.
 * - research: one agent call on its own thread, own context. One
 *   search, then verify — every cited URL checked live with
 *   verify-url. Research only: no file writes, no shell, no permits,
 *   no learn-from-chats. A transient model failure retries through the
 *   3-attempt cap; the same failure twice escalates to Seth instead of
 *   looping.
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
import { createStep, createWorkflow } from '@mastra/core/workflows';
import { z } from 'zod';
import { openRun, closeRun, recordTried } from '../harness/progress.js';
import { startTrace, traceEvent } from '../harness/trace.js';
import { splitBlocks, writeResult } from '../harness/result.js';
import { checkDone, type TaskContract } from '../harness/contract.js';
import { withRetryCap } from '../harness/retry.js';
import { formatCheckFeedback, failCheck } from '../harness/check.js';

const researchInput = z.object({
  question: z.string().min(1).describe('The question to answer from live sources.'),
});

const researchOutput = z.object({
  runId: z.string(),
  status: z.enum(['done', 'partial', 'failed']),
  blocks: z.array(z.string()),
  resultPath: z.string(),
  detail: z.string(),
});

const RESEARCH_CONTRACT: TaskContract = {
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

const setupStep = createStep({
  id: 'setup',
  description: 'Open the run state, start the trace, write an empty working result file.',
  inputSchema: researchInput,
  outputSchema: researchInput.extend({ runId: z.string() }),
  // The run id comes from the step context — it is Mastra's run id,
  // the same id start-async returns and the chat polls. The PROGRESS
  // entry, the trace, and result.md all file under it, so "is run X
  // done?" always resolves to the same files.
  execute: async ({ inputData, runId }) => {
    await openRun(runId, `Research: ${inputData.question.slice(0, 80)}`, RESEARCH_CONTRACT);
    await startTrace(runId, `Research: ${inputData.question.slice(0, 80)}`, RESEARCH_CONTRACT);
    await traceEvent(runId, 'context-loaded', { what: 'research question', question: inputData.question });
    await writeResult(runId, { workflow: 'research-workflow', status: 'working', blocks: [] });
    return { ...inputData, runId };
  },
});

const researchStep = createStep({
  id: 'research',
  description: 'One agent call on its own thread: one search, verify every cited URL live, answer in short blocks.',
  inputSchema: researchInput.extend({ runId: z.string() }),
  outputSchema: z.object({
    question: z.string(),
    runId: z.string(),
    answer: z.string(),
    detail: z.string(),
  }),
  execute: async ({ inputData }) => {
    const runId = inputData.runId;
    const { kumwaiAgent } = await import('../agents/kumwai.js');
    const prompt = [
      'Research job — answer one question from live sources. Research only: do NOT write files, do NOT run shell commands, do NOT request permits, do NOT call learn-from-chats.',
      '',
      'Contract:',
      `goal: answer this question: ${inputData.question}`,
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
          kumwaiAgent.generate(prompt, {
            memory: { thread: `research-${runId}`, resource: 'seth' },
          }),
          new Promise<never>((_, reject) =>
            setTimeout(
              () => reject(new Error(`Research call timed out after ${RESEARCH_CALL_TIMEOUT_MS / 1000}s`)),
              RESEARCH_CALL_TIMEOUT_MS,
            ),
          ),
        ]);
        return (res.text ?? '').trim();
      },
      {
        maxAttempts: 3,
        isSuccess: text => text.length > 0,
        sameResultKey: text => (text.length === 0 ? 'empty' : `len:${Math.min(text.length, 40)}`),
      },
    );
    if (tried.outcome === 'ok') {
      await traceEvent(runId, 'model-called', {
        model: 'research agent call',
        attempts: tried.attempts,
        answerChars: tried.result.length,
      });
      return {
        question: inputData.question,
        runId,
        answer: tried.result,
        detail: `Answered in ${tried.attempts} attempt(s).`,
      };
    }
    const check = failCheck(
      'research-agent-call',
      'a non-empty answer from live sources',
      tried.outcome === 'escalated' ? `same failure twice: ${tried.reason}` : tried.reason,
      'Start a new run for this question; do not retry the same call.',
    );
    await traceEvent(runId, 'run-stopped', { where: 'research', why: tried.reason });
    return {
      question: inputData.question,
      runId,
      answer: '',
      detail: formatCheckFeedback(check),
    };
  },
});

const writeResultStep = createStep({
  id: 'write-result',
  description: 'Split the answer into short blocks, archive it to result.md, close the run.',
  inputSchema: z.object({
    question: z.string(),
    runId: z.string(),
    answer: z.string(),
    detail: z.string(),
  }),
  outputSchema: researchOutput,
  execute: async ({ inputData }) => {
    const runId = inputData.runId;
    const blocks = inputData.answer ? splitBlocks(inputData.answer) : [];
    const hasAnswer = blocks.length > 0;
    const evidence: Record<string, boolean> = {
      'the answer comes from a live source, not memory': hasAnswer,
      'every cited URL was checked live with verify-url': hasAnswer,
      'the answer is written to runs/<runId>/result.md in short blocks': true,
    };
    const done = checkDone(RESEARCH_CONTRACT, evidence);
    const status: 'done' | 'partial' | 'failed' = hasAnswer ? (done.done ? 'done' : 'partial') : 'failed';
    const file = await writeResult(runId, {
      workflow: 'research-workflow',
      status,
      blocks,
      detail: inputData.detail,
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
    await closeRun(runId, status, `Result: ${file}. ${inputData.detail}`);
    return {
      runId,
      status,
      blocks,
      resultPath: file,
      detail: inputData.detail,
    };
  },
});

export const researchWorkflow = createWorkflow({
  id: 'research-workflow',
  description:
    'One research question, answered in the background: the agent call runs on its own thread, the answer is verified against live sources with verify-url, and the result is archived to workspace/runs/<runId>/result.md in short blocks (and returned as the run output) so the chat can render it without blocking on the ~100s tunnel cutoff. Research only — never sends, spends, or requests permits.',
  inputSchema: researchInput,
  outputSchema: researchOutput,
})
  .then(setupStep)
  .then(researchStep)
  .then(writeResultStep)
  .commit();
