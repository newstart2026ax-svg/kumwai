/**
 * Kumwai — harness / loop / graph test (Nov 24, 2026).
 *
 * Exercises the new layers:
 *  1. Contract: format + deterministic done check.
 *  2. Retry cap: same result twice escalates; success on retry passes;
 *     permanent failure stops after 3.
 *  3. Check feedback: expected / saw / next shape.
 *  4. Dossier check: complete passes; missing field and unverified
 *     source fail with named gaps.
 *  5. Progress + trace: append-only run state and JSONL trace round-trip.
 *  6. verify-url: live URL passes, dead URL fails with expected-vs-saw,
 *     localhost refused.
 *  7. Grader (live model call, one): exact duplicate dropped
 *     deterministically; new item kept; small talk dropped — against a
 *     TEMP memory dir, never the real one.
 *  8. Learn workflow end to end (live calls): extract → grade → record
 *     → log-outcome, against the temp memory dir.
 *  9. Prospecting workflow with a frozen brief: both nodes reused, no
 *     agent calls, brief written, contract met.
 * 10. Mastra instance loads with the prospecting workflow registered
 *     and verify-url on the agent.
 *
 * Run: npx tsx scripts/harness-test.ts
 * Live model calls: 3 (one grader, one extract, one grade inside the
 * workflow) — about a tenth of a cent. Network: verify-url + the model
 * calls go through the proxy like web-search does.
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const TMP_ROOT = '/tmp/kumwai-harness-test';
const TMP_MEMORY = path.join(TMP_ROOT, 'memory');
const TMP_PROGRESS = path.join(TMP_ROOT, 'PROGRESS.md');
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

async function main() {
  console.log('Kumwai harness test — deterministic first, then live\n');
  await rm(TMP_ROOT, { recursive: true, force: true });
  await mkdir(TMP_MEMORY, { recursive: true });
  await writeFile(
    path.join(TMP_MEMORY, 'MEMORY.md'),
    '# MEMORY.md\n\n## Facts\n- Seth\'s favorite song is Everything That Glitters (Is Not Gold) by Dan Seals.\n',
    'utf8',
  );

  const { formatContract, checkDone } = await import('../src/mastra/harness/contract.js');
  const progress = await import('../src/mastra/harness/progress.js');
  const trace = await import('../src/mastra/harness/trace.js');
  const { withRetryCap } = await import('../src/mastra/harness/retry.js');
  const { formatCheckFeedback, failCheck } = await import('../src/mastra/harness/check.js');
  const { checkDossier, DOSSIER_CHECK_TEXT } = await import('../src/mastra/harness/dossier.js');
  const { verifyUrlTool } = await import('../src/mastra/tools/web.js');
  const { gradeLearnedItems, recordLearnedItems } = await import(
    '../src/mastra/memory/learn-from-chats.js'
  );
  const { loadFrozenNode } = await import('../src/mastra/workflows/prospecting.js');
  const { mastra } = await import('../src/mastra/index.js');
  const { kumwaiAgent } = await import('../src/mastra/agents/kumwai.js');

  // 1. Contract.
  const contract = {
    goal: 'Test the contract',
    inputs: ['nothing'],
    output: 'a pass/fail',
    doneWhen: ['a is checked', 'b is checked'],
  };
  const rendered = formatContract(contract);
  check('Contract formats with goal + done_when', rendered.includes('goal: Test the contract') && rendered.includes('- a is checked'));
  const done = checkDone(contract, { 'a is checked': true, 'b is checked': false });
  check('checkDone names the missing item', !done.done && done.missing[0] === 'b is checked', `missing=${done.missing.join(',')}`);
  const doneAll = checkDone(contract, { 'a is checked': true, 'b is checked': true });
  check('checkDone passes when all evidence is present', doneAll.done);

  // 2. Retry cap.
  const sameTwice = await withRetryCap(
    async () => ({ code: 'E1' }),
    { maxAttempts: 3, isSuccess: () => false, sameResultKey: r => r.code },
  );
  check('Same result twice escalates', sameTwice.outcome === 'escalated' && sameTwice.attempts === 2, `${sameTwice.outcome} after ${sameTwice.attempts}`);
  let tries = 0;
  const secondTime = await withRetryCap(
    async () => {
      tries++;
      if (tries < 2) throw new Error('transient');
      return 'done';
    },
    { maxAttempts: 3 },
  );
  check('Success on retry passes', secondTime.outcome === 'ok' && secondTime.attempts === 2, `${secondTime.outcome} after ${secondTime.attempts}`);
  let badTries = 0;
  const alwaysBad = await withRetryCap(
    async () => ({ code: `E${++badTries}` }),
    {
      maxAttempts: 3,
      isSuccess: () => false,
      sameResultKey: r => r.code,
    },
  );
  check('Different failures stop after 3 attempts', alwaysBad.outcome === 'failed' && alwaysBad.attempts === 3, `${alwaysBad.outcome} after ${alwaysBad.attempts}`);

  // 3. Check feedback.
  const fb = formatCheckFeedback(failCheck('verify-url', 'HTTP 200', 'HTTP 404', 'Find another source.', 'page does not exist'));
  check(
    'Check feedback carries expected/saw/diff/next',
    fb.includes('EXPECTED HTTP 200') && fb.includes('SAW HTTP 404') && fb.includes('DIFF page does not exist') && fb.includes('NEXT Find another source.'),
  );

  // 4. Dossier check.
  const goodDossier = {
    company: 'Test Health',
    size: '10,000 employees',
    agentUse: 'AI agents triage prior auth, per their engineering blog',
    recentIncidents: ['Oct 2026 breach, 40,000 records, company statement'],
    ciso: { name: 'Jane Ciso', linkedin: 'https://www.linkedin.com/in/janeciso' },
    gateFit: 'MedGate — healthcare prior auth',
    whyNow: 'Breach last month, CISO hiring for agent governance',
    sources: [
      { claim: 'size', url: 'https://example.com/size', verified: true },
      { claim: 'agentUse', url: 'https://example.com/agents', verified: true },
      { claim: 'incident', url: 'https://example.com/breach', verified: true },
      { claim: 'ciso', url: 'https://example.com/ciso', verified: true },
      { claim: 'gateFit', url: 'https://example.com/gate', verified: true },
      { claim: 'whyNow', url: 'https://example.com/why', verified: true },
    ],
  };
  const good = checkDossier(goodDossier);
  check('Complete dossier passes', good.complete, good.result ? '' : '');
  const unverified = checkDossier({
    ...goodDossier,
    sources: goodDossier.sources.map(s => (s.claim === 'agentUse' ? { ...s, verified: false } : s)),
  });
  check('Unverified source fails with a named gap', !unverified.complete && unverified.unverified.includes('agentUse'), `unverified=${unverified.unverified.join(',')}`);
  const missingField = checkDossier({ ...goodDossier, whyNow: '' });
  check('Missing field fails with a named gap', !missingField.complete && missingField.missing.some(m => m.startsWith('whyNow')), `missing=${missingField.missing.join(',')}`);
  check('Dossier check text exists for the prompts', DOSSIER_CHECK_TEXT.includes('checked LIVE with verify-url'));

  // 5. Progress + trace (temp files, never the real workspace).
  await progress.openRun('test-run-1', 'Harness test run', contract, TMP_PROGRESS);
  await progress.recordTried('test-run-1', 'checked the contract', 'pass', TMP_PROGRESS);
  await progress.recordDeadEnd('test-run-1', 'dead end example', TMP_PROGRESS);
  await progress.setNextCheck('test-run-1', 'run the live tests', TMP_PROGRESS);
  await progress.closeRun('test-run-1', 'done', 'all deterministic checks green', TMP_PROGRESS);
  const progressText = await progress.readProgress(TMP_PROGRESS);
  check(
    'PROGRESS.md records the run',
    progressText.includes('## run test-run-1') && progressText.includes('TRIED checked the contract → pass') && progressText.includes('DEAD END dead end example') && progressText.includes('NEXT run the live tests') && progressText.includes('CLOSED done'),
  );
  await trace.startTrace('test-run-1', 'Harness test run', contract, TMP_RUNS);
  await trace.traceEvent('test-run-1', 'tool-called', { tool: 'verify-url', status: 'live' }, TMP_RUNS);
  await trace.traceEvent('test-run-1', 'run-stopped', { where: 'test', why: 'done' }, TMP_RUNS);
  const events = await trace.readTrace('test-run-1', TMP_RUNS);
  check('Trace round-trips run-started + events', events.length === 3 && events[0].type === 'run-started' && events[1].type === 'tool-called', `${events.length} event(s)`);
  const noTrace = await trace.readTrace('no-such-run', TMP_RUNS);
  check('Missing trace reads as empty', noTrace.length === 0);

  // 6. verify-url (live network, deterministic answers).
  const live = await verifyUrlTool.execute({ url: 'https://example.com' });
  check('verify-url: example.com is live', live.status === 'live', `${live.status} HTTP ${live.httpStatus ?? '?'}`);
  const dead = await verifyUrlTool.execute({ url: 'https://example.com/this-page-does-not-exist-12345' });
  check('verify-url: missing page is dead with expected-vs-saw', dead.status === 'dead' && (dead.detail ?? '').includes('EXPECTED HTTP 200') && (dead.detail ?? '').includes('SAW HTTP 404'), `${dead.status} HTTP ${dead.httpStatus ?? '?'}`);
  const refused = await verifyUrlTool.execute({ url: 'http://localhost:9999/x' });
  check('verify-url: localhost refused', refused.status === 'refused', refused.status);

  // 7. Grader, live model call, temp memory only.
  const graded = await gradeLearnedItems([
    { text: "Seth's favorite song is Everything That Glitters (Is Not Gold) by Dan Seals.", durable: true, section: 'Facts' },
    { text: 'Seth prefers Circle K for cigarettes.', durable: true, section: 'Preferences' },
    { text: 'The weather is nice today.', durable: false, section: 'Facts' },
  ]);
  check(
    'Grader drops the exact duplicate deterministically',
    graded.dropped >= 1 && !graded.graded.some(g => g.text.includes('Everything That Glitters')),
    `kept=${graded.graded.length} dropped=${graded.dropped} — ${graded.detail}`,
  );
  check(
    'Grader keeps the new durable item',
    graded.graded.some(g => g.text.includes('Circle K')),
    `kept: ${graded.graded.map(g => g.text).join(' | ')}`,
  );
  check(
    'Grader drops the small talk',
    !graded.graded.some(g => g.text.includes('weather is nice')),
    `kept: ${graded.graded.map(g => g.text).join(' | ')}`,
  );

  // 7b. Within-batch dedupe in the recorder.
  const recorded = await recordLearnedItems([
    { text: 'Seth prefers Circle K for cigarettes.', durable: true, section: 'Preferences' },
    { text: 'Seth prefers Circle K for cigarettes.', durable: true, section: 'Preferences' },
  ]);
  check('Recorder writes a duplicated item once', recorded.curated === 1 && recorded.skipped === 1, `curated=${recorded.curated} skipped=${recorded.skipped}`);

  // 8. Learn workflow end to end, temp memory only.
  try {
    const workflow = mastra.getWorkflow('learnFromChatsWorkflow');
    const run = await workflow.createRun();
    const started = await run.start({
      inputData: {
        threadId: 'harness-test',
        resourceId: 'seth',
        messages: [
          { role: 'user', content: 'I decided to quit Huss and focus on Tether full-time starting in January.' },
          { role: 'assistant', content: 'Noted — that is a decision worth recording.' },
        ],
      },
    });
    const result = (started as { result?: { extracted?: number; graded?: number; logged?: number; curated?: number; skipped?: number; detail?: string } }).result;
    check('Learn workflow completes', started.status === 'success' && !!result, `status=${started.status}`);
    check('Learn workflow extracted and curated the decision', (result?.extracted ?? 0) >= 1 && (result?.curated ?? 0) >= 1, `extracted=${result?.extracted} curated=${result?.curated} — ${result?.detail ?? ''}`);
    const memoryAfter = await readFile(path.join(TMP_MEMORY, 'MEMORY.md'), 'utf8');
    check('Decision landed in the temp MEMORY.md', memoryAfter.includes('quit Huss'), 'not found in temp MEMORY.md');
  } catch (err) {
    check('Learn workflow end to end', false, String(err));
  }

  // 9. Prospecting workflow with a frozen brief — no agent calls.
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
    const briefPath = path.join(TMP_ROOT, 'frozen-brief.md');
    await writeFile(briefPath, frozenBrief, 'utf8');
    // loadFrozenNode resolves inside workspace/ only — confirm the guard holds for outside paths.
    const outside = await loadFrozenNode(briefPath, 'breach-watch');
    check('Frozen node outside workspace is refused (guard holds)', outside === null, outside === null ? '' : 'leaked');

    // Now the same brief inside the real workspace, so the workflow can resume from it.
    const wsBrief = 'prospecting/harness-test-frozen-brief.md';
    const wsBriefFull = path.join(process.cwd(), 'workspace', wsBrief);
    await mkdir(path.dirname(wsBriefFull), { recursive: true });
    await writeFile(wsBriefFull, frozenBrief, 'utf8');
    const loaded = await loadFrozenNode(wsBrief, 'breach-watch');
    check('Frozen node inside workspace loads', loaded !== null && loaded.includes('Frozen Health'), loaded === null ? 'null' : 'loaded');

    const workflow = mastra.getWorkflow('prospectingWorkflow');
    const run = await workflow.createRun();
    const started = await run.start({
      inputData: {
        vertical: 'healthcare',
        resumeFrom: wsBrief,
      },
    });
    const result = (started as { result?: { briefPath?: string; nodes?: { breachWatch?: string; prospectHunt?: string }; done?: boolean; detail?: string } }).result;
    check('Prospecting workflow completes from frozen brief', started.status === 'success' && !!result, `status=${started.status}`);
    check(
      'Both nodes reused frozen (no agent calls)',
      result?.nodes?.breachWatch === 'frozen' && result?.nodes?.prospectHunt === 'frozen',
      `breach=${result?.nodes?.breachWatch} hunt=${result?.nodes?.prospectHunt}`,
    );
    check('Frozen run meets the contract', result?.done === true, result?.detail ?? '');
    if (result?.briefPath) {
      const brief = await readFile(result.briefPath, 'utf8');
      check('New brief carries frozen markers', brief.includes('status:passed') && brief.includes('Frozen Health'));
      await rm(result.briefPath, { force: true });
    }
    await rm(wsBriefFull, { force: true });
  } catch (err) {
    check('Prospecting workflow frozen-resume path', false, String(err));
  }

  // 10. Registration.
  check('Prospecting workflow registered', !!mastra.getWorkflow('prospectingWorkflow'));
  const agentTools = await kumwaiAgent.listTools();
  const toolNames = Object.keys(agentTools).sort();
  check('Agent has verify-url', 'verifyUrl' in agentTools, toolNames.join(','));

  console.log(
    failures === 0
      ? '\nHarness test: all green.'
      : `\nHarness test: ${failures} failure(s).`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(err => {
  console.error('FAIL  harness test crashed:', err);
  process.exit(1);
});
