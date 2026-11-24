/**
 * Kumwai — background-run test (Nov 24, 2026).
 *
 * Exercises the background-run fix:
 *  1. Block split: deterministic — short text stays one block, long
 *     paragraphs split at sentence ends, every block fits the cap,
 *     headings stay with the paragraph that follows.
 *  2. Result file: write/read round-trip in a temp dir; missing run
 *     reads null.
 *  3. Tool without a Mastra instance: fails cleanly and points at the
 *     HTTP seam (POST /api/workflows/<id>/start-async).
 *  4. Tool with the real Mastra instance, research kind: starts a run
 *     (live model call — one search + verify), returns the run id
 *     immediately; polling the run reaches success, the output blocks
 *     are short, and the result file on disk matches the polled id.
 *  5. Prospecting workflow via startAsync from a frozen brief (no
 *     agent calls): the merge step writes result.md + blocks, and the
 *     polled run output carries them.
 *  6. Registration: research workflow registered, agent has the
 *     start-background-run tool.
 *  7. Trigger routing — static: the instruction conflict is gone —
 *     "one search, then answer" is scoped to quick questions only,
 *     the hard background trigger is present, and the fabrication
 *     and echo guards are present.
 *  8. Trigger routing — live: one agent turn with a research
 *     question must call start-background-run (not webSearch /
 *     fetchPage inline) and reply short with a RUN: line. The
 *     spawned research run is abandoned when this process exits;
 *     its files are deleted after asserting.
 *
 * Run: npx tsx scripts/background-run-test.ts
 * Live model calls: 2 (the research run + the routing turn; the
 * routing turn also spawns a research run that is abandoned when
 * the process exits) — about a fifth of a cent total.
 * The research run appends to the real PROGRESS.md (append-only by
 * design, like any real run); its result dir + trace are deleted
 * after asserting.
 */
import { mkdir, readFile, rm, writeFile, access } from 'node:fs/promises';
import path from 'node:path';

const TMP_ROOT = '/tmp/kumwai-background-test';
const TMP_MEMORY = path.join(TMP_ROOT, 'memory');
const TMP_RUNS = path.join(TMP_ROOT, 'runs');

// tsx does not load .env (the server starts with node --env-file=.env,
// which does). Load it here so live calls have their key — values are
// never printed. Must run before any kumwai module loads.
for (const line of (await readFile('.env', 'utf8')).split('\n')) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) continue;
  const eq = trimmed.indexOf('=');
  if (eq === -1) continue;
  const key = trimmed.slice(0, eq).trim();
  const value = trimmed.slice(eq + 1).trim();
  if (key && !(key in process.env)) process.env[key] = value;
}

// Point block memory at the temp dir BEFORE any kumwai module loads.
process.env.KUMWAI_MEMORY_DIR = TMP_MEMORY;

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
}

async function pollRun(workflow: any, runId: string, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const run = await workflow.getWorkflowRunById(runId);
    if (
      run &&
      ['success', 'failed', 'canceled', 'bailed'].includes(run.status)
    ) {
      return run;
    }
    await new Promise(r => setTimeout(r, 2000));
  }
  return null;
}

async function main() {
  console.log('Kumwai background-run test — deterministic first, then live\n');
  await rm(TMP_ROOT, { recursive: true, force: true });
  await mkdir(TMP_MEMORY, { recursive: true });
  await writeFile(path.join(TMP_MEMORY, 'MEMORY.md'), '# MEMORY.md\n\n## Facts\n- Test memory.\n', 'utf8');

  const { splitBlocks, writeResult, readResult, resultFilePath, MAX_BLOCK_CHARS } =
    await import('../src/mastra/harness/result.js');
  const { startBackgroundRunTool } = await import('../src/mastra/tools/background.js');
  const { loadFrozenNode } = await import('../src/mastra/workflows/prospecting.js');
  const { mastra } = await import('../src/mastra/index.js');
  const { kumwaiAgent } = await import('../src/mastra/agents/kumwai.js');

  // 1. Block split.
  check('Short text stays one block', splitBlocks('One short paragraph.').length === 1);
  check(
    'Two paragraphs become two blocks',
    splitBlocks('First paragraph.\n\nSecond paragraph.').length === 2,
  );
  const longPara = Array.from({ length: 20 }, (_, i) => `Sentence number ${i + 1} carries a fact worth keeping.`).join(' ');
  const longBlocks = splitBlocks(longPara);
  check(
    'Long paragraph splits at sentence ends, every block fits the cap',
    longBlocks.length > 1 && longBlocks.every(b => b.length <= MAX_BLOCK_CHARS),
    `${longBlocks.length} blocks, longest ${Math.max(...longBlocks.map(b => b.length))} chars from ${longPara.length}`,
  );
  check(
    'Split is lossless (sentences survive, in order)',
    longBlocks.join(' ').replace(/\s+/g, ' ').trim() === longPara.replace(/\s+/g, ' ').trim(),
  );
  const headed = splitBlocks('## Findings\n\nThe first finding is here.');
  check('Heading stays with the paragraph that follows', headed.length === 1 && headed[0].startsWith('## Findings'));
  check('Empty text splits to no blocks', splitBlocks('   \n\n  ').length === 0);

  // 2. Result file round-trip in a temp dir.
  const testRun = 'test-run-1';
  await writeResult(
    testRun,
    { workflow: 'research-workflow', status: 'working', blocks: [] },
    TMP_RUNS,
  );
  const working = await readResult(testRun, TMP_RUNS);
  check('Working result reads back with no blocks', working?.status === 'working' && working.blocks.length === 0);
  const blocks = ['First block.', 'Second block, a little longer.'];
  await writeResult(
    testRun,
    { workflow: 'research-workflow', status: 'done', blocks, detail: 'Test answer.' },
    TMP_RUNS,
  );
  const done = await readResult(testRun, TMP_RUNS);
  check(
    'Done result round-trips blocks + status + workflow',
    done?.status === 'done' &&
      done.workflow === 'research-workflow' &&
      done.blocks.length === 2 &&
      done.blocks[1] === blocks[1],
    JSON.stringify(done?.blocks),
  );
  check('Missing run reads null', (await readResult('no-such-run', TMP_RUNS)) === null);

  // 3. Tool without a Mastra instance fails cleanly.
  const noMastra = await startBackgroundRunTool.execute({ kind: 'research', question: 'Test?' });
  check(
    'Tool without mastra fails cleanly and points at the HTTP seam',
    noMastra.status === 'failed' && noMastra.detail.includes('POST /api/workflows/research-workflow/start-async'),
    noMastra.detail,
  );
  const noQuestion = await startBackgroundRunTool.execute(
    { kind: 'research' },
    { mastra } as any,
  );
  check(
    'Tool refuses research with no question',
    noQuestion.status === 'failed' && noQuestion.detail.includes('needs a question'),
    noQuestion.detail,
  );

  // 4. Tool with the real Mastra instance, research kind — live.
  try {
    const started = await startBackgroundRunTool.execute(
      {
        kind: 'research',
        question: 'What is example.com for, according to the page itself? Check the URL live with verify-url before you cite it.',
      },
      { mastra } as any,
    );
    check('Tool starts a research run and returns a run id', started.status === 'started' && !!started.runId, started.detail);
    check('Tool names the research workflow', started.workflowId === 'research-workflow', started.workflowId);
    if (started.status === 'started' && started.runId) {
      const workflow = mastra.getWorkflow('researchWorkflow');
      // 420s: a hung model call times out at 120s per attempt, 3
      // attempts max — the run must terminate within this window.
      const run = await pollRun(workflow, started.runId, 420_000);
      check('Research run reaches success', run?.status === 'success', `status=${run?.status ?? 'timed out'}`);
      const result = run?.result as { blocks?: string[]; resultPath?: string; status?: string } | undefined;
      check(
        'Research output carries short blocks',
        Array.isArray(result?.blocks) && result.blocks.length >= 1 && result.blocks.every(b => b.length <= MAX_BLOCK_CHARS),
        `${result?.blocks?.length ?? 0} blocks`,
      );
      check(
        'Research answer is about example.com',
        (result?.blocks?.join(' ') ?? '').toLowerCase().includes('example'),
        result?.blocks?.join(' ').slice(0, 120) ?? '',
      );
      const file = resultFilePath(started.runId);
      let onDisk: string | null = null;
      try {
        onDisk = await readFile(file, 'utf8');
      } catch {
        onDisk = null;
      }
      check(
        'Result file on disk under the polled run id',
        onDisk !== null && onDisk.includes('status: done'),
        file,
      );
      // Clean up the test run's files (PROGRESS.md entries stay — append-only by design).
      await rm(path.join(process.cwd(), 'workspace', 'runs', started.runId), { recursive: true, force: true });
      await rm(path.join(process.cwd(), 'workspace', 'runs', `${started.runId}.jsonl`), { force: true });
    }
  } catch (err) {
    check('Research run via the tool', false, String(err));
  }

  // 5. Prospecting via startAsync from a frozen brief — no agent calls.
  try {
    const frozenBrief = [
      '# Prospecting brief — healthcare — 2026-11-24',
      '',
      '<!-- FROZEN -->',
      '',
      '## Breach watch — passed',
      '<!-- node:breach-watch status:passed -->',
      'Company: Frozen Health',
      'What happened: test breach, company statement',
      'Numbers: 1,000 records',
      'Agent action Tether would have held: export of patient records',
      '<!-- /node:breach-watch -->',
      '',
      '## Prospect hunt — passed',
      '<!-- node:prospect-hunt status:passed -->',
      'Name: Frozen Health',
      'Proof: agents triage prior auth, engineering blog',
      'CISO: Jane Ciso',
      '<!-- /node:prospect-hunt -->',
      '',
    ].join('\n');
    const wsBrief = 'prospecting/background-test-frozen-brief.md';
    const wsBriefFull = path.join(process.cwd(), 'workspace', wsBrief);
    await mkdir(path.dirname(wsBriefFull), { recursive: true });
    await writeFile(wsBriefFull, frozenBrief, 'utf8');
    const loaded = await loadFrozenNode(wsBrief, 'breach-watch');
    check('Frozen node loads for the background test', loaded !== null && loaded.includes('Frozen Health'));

    const workflow = mastra.getWorkflow('prospectingWorkflow');
    const prospectingRun = await workflow.createRun();
    const { runId } = await prospectingRun.startAsync({
      inputData: { vertical: 'healthcare', resumeFrom: wsBrief },
    });
    check('Prospecting startAsync returns a run id', !!runId, runId);
    const run = await pollRun(workflow, runId, 60_000);
    check('Prospecting run reaches success', run?.status === 'success', `status=${run?.status ?? 'timed out'}`);
    const result = run?.result as { blocks?: string[]; resultPath?: string; briefPath?: string } | undefined;
    check(
      'Prospecting output carries blocks from the frozen nodes',
      Array.isArray(result?.blocks) &&
        result.blocks.length >= 1 &&
        result.blocks.join(' ').includes('Frozen Health'),
      `${result?.blocks?.length ?? 0} blocks`,
    );
    const file = resultFilePath(runId);
    let onDisk: string | null = null;
    try {
      onDisk = await readFile(file, 'utf8');
    } catch {
      onDisk = null;
    }
    check(
      'Prospecting result file on disk under the polled run id',
      onDisk !== null && onDisk.includes('status: done') && onDisk.includes('Frozen Health'),
      file,
    );
    if (result?.briefPath) await rm(result.briefPath, { force: true });
    await rm(wsBriefFull, { force: true });
    await rm(path.join(process.cwd(), 'workspace', 'runs', runId), { recursive: true, force: true });
    await rm(path.join(process.cwd(), 'workspace', 'runs', `${runId}.jsonl`), { force: true });
  } catch (err) {
    check('Prospecting run via startAsync', false, String(err));
  }

  // 6. Registration.
  check('Research workflow registered', !!mastra.getWorkflow('researchWorkflow'));
  const agentTools = await kumwaiAgent.listTools();
  check('Agent has start-background-run', 'startBackgroundRun' in agentTools, Object.keys(agentTools).sort().join(','));

  // 7. Trigger routing — static: the instruction conflict is gone.
  // The shipped agent file must carry the hard trigger and the
  // guards, and must NOT carry the old "one search, then answer"
  // rule as a general research instruction.
  const agentSrc = await readFile('src/mastra/agents/kumwai.ts', 'utf8');
  check(
    'Instructions route first, before anything else',
    agentSrc.includes('ROUTE FIRST') &&
      agentSrc.includes('If the answer needs a live source') &&
      agentSrc.includes('it goes to a BACKGROUND RUN'),
  );
  check(
    'Instructions forbid inline webSearch in a chat turn',
    agentSrc.includes('In a chat turn with Seth, NEVER call webSearch, fetchPage, or verify-url yourself'),
  );
  check(
    'Instructions scope "one search, then answer" to quick questions only',
    agentSrc.includes('"One search, then answer" applies ONLY to quick questions that need no live source'),
  );
  check(
    'Instructions carry the hard background trigger',
    agentSrc.includes('HARD RULE, no judgment call') &&
      agentSrc.includes('call start-background-run FIRST'),
  );
  check(
    'Instructions carry the fabrication guard',
    agentSrc.includes('Never answer a research question from memory or guess'),
  );
  check(
    'Instructions carry the echo guard',
    agentSrc.includes('never contradict your own status check to match it'),
  );
  check(
    'Old conflicting research rule is gone',
    !agentSrc.includes('Keep research short: one search, then answer'),
  );

  // 8. Trigger routing — live: a research question must route to
  // start-background-run, not to an inline webSearch answer.
  try {
    const routing = await kumwaiAgent.generate(
      [
        {
          role: 'user',
          content:
            'What was the most recent healthcare data breach, and what agent action would Tether have held?',
        },
      ],
      { resourceId: 'seth', threadId: 'background-test-routing' },
    );
    const r = routing as unknown as Record<string, unknown>;
    // Mastra wraps tool calls as { type, runId, from, payload: { toolName, ... } } —
    // the name lives inside payload, not at the top level.
    const nameOf = (t: unknown): string => {
      const o = t as { payload?: { toolName?: string }; toolName?: string; toolId?: string } | null;
      return o?.payload?.toolName ?? o?.toolName ?? o?.toolId ?? '?';
    };
    const resultOf = (t: unknown): { runId?: string } | undefined => {
      const o = t as { payload?: { result?: { runId?: string } }; result?: { runId?: string } } | null;
      return o?.payload?.result ?? o?.result;
    };
    const toolCalls: unknown[] = [];
    const top = r.toolCalls as unknown[] | undefined;
    if (Array.isArray(top)) toolCalls.push(...top);
    const steps = r.steps as Array<{ toolCalls?: unknown[] }> | undefined;
    if (Array.isArray(steps)) {
      for (const s of steps) if (Array.isArray(s.toolCalls)) toolCalls.push(...s.toolCalls);
    }
    const names = toolCalls.map(nameOf);
    const wentBackground = names.some(
      n => n.includes('start-background-run') || n.includes('startBackgroundRun'),
    );
    const answeredInline = names.some(n =>
      ['webSearch', 'fetchPage', 'verifyUrl', 'web-search', 'fetch-page', 'verify-url'].some(k =>
        n.includes(k),
      ),
    );
    const text = (r.text as string | undefined) ?? '';
    check(
      'Routing turn did not suspend on a permit',
      r.finishReason !== 'suspended',
      `finishReason=${String(r.finishReason ?? '?')}`,
    );
    check(
      'Research question routes to start-background-run',
      wentBackground,
      names.join(', ') || 'no tool calls',
    );
    check(
      'Research question does NOT answer inline via webSearch/fetchPage',
      !answeredInline,
      names.join(', ') || 'no tool calls',
    );
    check('Reply names the run with a RUN: line', text.includes('RUN:'), text.slice(0, 160));
    check(
      'Reply is short (the run is the answer, not a giant inline reply)',
      text.length < 600,
      `${text.length} chars`,
    );
    // Clean up the spawned research run's files (the run itself dies
    // with this process).
    const toolResults = r.toolResults as unknown[] | undefined;
    const runResult = Array.isArray(toolResults)
      ? toolResults.find(
          t => nameOf(t).includes('startBackgroundRun') || nameOf(t).includes('start-background-run'),
        )
      : undefined;
    const spawnedRunId = resultOf(runResult)?.runId;
    if (spawnedRunId) {
      await rm(path.join(process.cwd(), 'workspace', 'runs', spawnedRunId), {
        recursive: true,
        force: true,
      });
      await rm(path.join(process.cwd(), 'workspace', 'runs', `${spawnedRunId}.jsonl`), {
        force: true,
      });
    }
  } catch (err) {
    check('Research question routes to start-background-run', false, String(err));
  }

  console.log(
    failures === 0
      ? '\nBackground-run test: all green.'
      : `\nBackground-run test: ${failures} failure(s).`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(err => {
  console.error('FAIL  background-run test crashed:', err);
  process.exit(1);
});
