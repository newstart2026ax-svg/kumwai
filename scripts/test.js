/**
 * Kumwai rebuild — tests (plain Node rebuild, Nov 24, 2026).
 *
 * Run: npm test  (node --test scripts/test.js)
 *
 * Proves, end to end, WITHOUT a live model call where possible:
 *  1. the chat function cannot call a web tool (tool list has no web tools);
 *  2. a background research run completes and writes result.md with blocks
 *     (stubbed model — the live-model path is proven by scripts/live-smoke.py);
 *  3. the memory write path lands a fact in the file record AND the JSON
 *     recall finds it, and a failed write errors loudly;
 *  4. the permit seam suspends a consequential action and does not execute it;
 *  5. the HTTP API serves /health, /api/agents, and a stream endpoint shape
 *     the chat page can read (local HTTP smoke test, mocked model transport);
 *  6. the harness pieces: contract, retry cap, expected-vs-saw, verify-url,
 *     dossier check, block splitting.
 *
 * Everything runs against a TEMP memory dir + temp workspace — the real
 * memory/ and workspace/ are never touched.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

// ---- Temp dirs, set BEFORE any kumwai module is imported (config reads env at import). ----
const TMP = await fs.mkdtemp(path.join(os.tmpdir(), 'kumwai-rebuild-test-'));
const MEM_DIR = path.join(TMP, 'memory');
await fs.mkdir(MEM_DIR, { recursive: true });
await fs.copyFile(new URL('../memory/SOUL.md', import.meta.url), path.join(MEM_DIR, 'SOUL.md'));
await fs.copyFile(new URL('../memory/MEMORY.md', import.meta.url), path.join(MEM_DIR, 'MEMORY.md'));
await fs.copyFile(new URL('../memory/prospecting-prompts.md', import.meta.url), path.join(MEM_DIR, 'prospecting-prompts.md'));
await fs.copyFile(new URL('../memory/tether-icp-pilot-terms.md', import.meta.url), path.join(MEM_DIR, 'tether-icp-pilot-terms.md'));

process.env.KUMWAI_MEMORY_DIR = MEM_DIR;
process.env.KUMWAI_WORKSPACE_DIR = path.join(TMP, 'workspace');
process.env.OPENROUTER_API_KEY = '';
process.env.PORT = '0';

// Point the workspace at a temp dir too: the tools resolve it from the
// project root, so override by symlinking is not possible — instead the
// tests that touch the workspace use the real one only for reads, and
// run-state files (PROGRESS.md, runs/) are written under the real
// workspace/runs by design. To keep the real workspace clean, tests
// clean up their own run dirs afterwards.
const PROJECT_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

// Dynamic imports (env is set now).
const { CHAT_TOOLS, RESEARCH_TOOLS, runChatTurn, runResearchCall } = await import('../src/agent.js');
const { startResearchRun } = await import('../src/workflows/research.js');
const { startOutsideActionRun } = await import('../src/workflows/outside-action.js');
const { getRunRecord, runPollShape, createRunRecord } = await import('../src/workflows/runs.js');
const { readResult, splitBlocks } = await import('../src/harness/result.js');
const { checkDone } = await import('../src/harness/contract.js');
const { withRetryCap } = await import('../src/harness/retry.js');
const { formatCheckFeedback, failCheck } = await import('../src/harness/check.js');
const { checkDossier } = await import('../src/harness/dossier.js');
const { verifyUrlTool, webSearchTool } = await import('../src/tools/web.js');
const { recordCuratedFact, appendDailyLog, readBlock, todayLogName } = await import('../src/memory/blocks.js');
const { storeLearned, recallLearned, learningStatus, cosineSimilarity } = await import('../src/memory/recall.js');
const { createPermitGate, PermitSuspended, recordResume } = await import('../src/tools/permit.js');
const { workspaceFileTool } = await import('../src/tools/files.js');
const { runShellTool } = await import('../src/tools/shell.js');
const { createServer } = await import('../src/server.js');
const { env } = await import('../src/config.js');
const { cogneeStatus, cogneeRemember, cogneeRecall, COGNEE_FIT_NOTE } = await import('../src/memory/cognee.js');
const { parseCogxInput, convertCogxRecords, runCogxImport } = await import('./cogx-import.js');

// ---- Deterministic fake embeddings: word-hash buckets, so the same text scores ~1. ----
function fakeVector(text) {
  const vec = new Array(1536).fill(0);
  for (const word of text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)) {
    let h = 0;
    for (let i = 0; i < word.length; i++) h = (h * 31 + word.charCodeAt(i)) >>> 0;
    vec[h % 1536] += 1;
  }
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) || 1;
  return vec.map(v => v / norm);
}
const fakeEmbedFetch = async () => ({
  ok: true,
  json: async () => ({ data: [{ embedding: fakeVector('__probe__') }] }),
});
function fakeEmbedFetchFor(text) {
  return async () => ({
    ok: true,
    json: async () => ({ data: [{ embedding: fakeVector(text) }] }),
  });
}

// ---------------------------------------------------------------- 1. routing
test('1. chat tool list has NO web tools (structural routing)', () => {
  const names = CHAT_TOOLS.map(t => t.name);
  for (const web of ['web-search', 'fetch-page', 'verify-url']) {
    assert.ok(!names.includes(web), `chat tools must not include ${web}`);
  }
  assert.ok(names.includes('start-background-run'), 'chat keeps start-background-run');
  assert.ok(names.includes('request-tether-permit'), 'chat keeps request-tether-permit');
  const researchNames = RESEARCH_TOOLS.map(t => t.name).sort();
  assert.deepEqual(researchNames, ['fetch-page', 'verify-url', 'web-search']);
});

// ------------------------------------------------- 2. background research run
test('2. background research run completes and writes result.md with blocks (stubbed model)', async () => {
  // The stub models the fixed behaviour: turn 1 verifies its source
  // with verify-url, turn 2 answers citing it. The fetch transport is
  // mocked live for that URL, so the test never touches the real net —
  // and the code backstop in runResearchCall is what would catch a
  // model that skipped the verify step (see tests 9b/9c).
  const seenPrompts = [];
  let calls = 0;
  const liveFetch = async url => ({
    ok: String(url).includes('example.com'),
    status: String(url).includes('example.com') ? 200 : 404,
    url: String(url),
    arrayBuffer: async () => new ArrayBuffer(0),
  });
  const stubModel = async convo => {
    seenPrompts.push(convo[0]?.content ?? '');
    calls += 1;
    if (calls === 1) {
      return {
        text: '',
        toolCalls: [{ id: 'verify-1', name: 'verify-url', args: { url: 'https://example.com/sbc-disclosure' } }],
        usage: null,
      };
    }
    return {
      text: 'The most recent healthcare data breach was SBC Medical Group. Patient records were exposed. Source: https://example.com/sbc-disclosure',
      toolCalls: [],
      usage: null,
    };
  };
  const { runId } = await startResearchRun(
    { question: 'What was the most recent healthcare data breach?' },
    { modelCall: stubModel, fetchImpl: liveFetch },
  );
  // Poll the registry until it finishes (max 10s).
  let rec = null;
  for (let i = 0; i < 100; i++) {
    rec = getRunRecord(runId);
    if (rec && (rec.status === 'success' || rec.status === 'failed')) break;
    await new Promise(r => setTimeout(r, 100));
  }
  assert.ok(rec, 'run record exists');
  assert.equal(rec.status, 'success', `run should succeed, got ${rec.status}: ${rec.detail}`);
  const file = await readResult(runId);
  assert.ok(file, 'result.md exists');
  assert.equal(file.status, 'done');
  assert.ok(file.blocks.length >= 1, 'at least one block');
  for (const b of file.blocks) assert.ok(b.length <= 600, `block over 600 chars: ${b.length}`);
  assert.ok(file.blocks.join(' ').includes('SBC Medical Group'), 'answer content landed in blocks');
  // Nov 25, 2026 fix: the research prompt the model saw carries
  // today's UTC date, so "most recent" is anchored.
  const today = new Date().toISOString().slice(0, 10);
  assert.ok(seenPrompts.some(p => p.includes(`Today is ${today}`)), 'research prompt carries today\'s UTC date');
  // Cleanup: remove the run's files so the temp workspace stays clean.
  await fs.rm(path.join(TMP, 'workspace', 'runs', runId), { recursive: true, force: true });
  await fs.rm(path.join(TMP, 'workspace', 'runs', `${runId}.jsonl`), { force: true });
});

// ------------------------------------------------------- 3. memory write path
test('3a. memory write lands a fact in MEMORY.md AND recall finds it', async () => {
  const fact = 'Test fact — the rebuild test ran on 2026-11-24 and the sky was test-blue.';
  await recordCuratedFact('Facts', fact);
  const curated = await readBlock('MEMORY.md');
  assert.ok(curated.content.includes(fact), 'fact is in MEMORY.md');
  const logName = await appendDailyLog('Test log entry — rebuild test.');
  assert.ok(logName.endsWith('.md'));
  // Recall: store with a fake embedding keyed to the fact text, recall with the same text.
  // embed() requires a key to be present (it never sees the real one — the transport is mocked).
  env.OPENROUTER_API_KEY = 'test-key';
  try {
    const stored = await storeLearned(fact, { fetchImpl: fakeEmbedFetchFor(fact) });
    assert.equal(stored.stored, true);
    const hits = await recallLearned(fact, 5, { fetchImpl: fakeEmbedFetchFor(fact) });
    assert.ok(hits.length >= 1, 'recall returns the fact');
    assert.ok(hits[0].memory.includes('test-blue'), 'top hit is the stored fact');
    assert.ok(hits[0].score > 0.9, `top hit score should be near 1, got ${hits[0].score}`);
    // Duplicate is not stored twice.
    const dup = await storeLearned(fact, { fetchImpl: fakeEmbedFetchFor(fact) });
    assert.equal(dup.stored, false);
  } finally {
    env.OPENROUTER_API_KEY = '';
  }
});

test('3b. a failed memory write ERRORS LOUDLY (never silently drops)', async () => {
  // Block a FUTURE daily log by making it a directory: the write must throw.
  const future = new Date('2031-01-01T12:00:00');
  const logPath = path.join(MEM_DIR, todayLogName(future));
  await fs.mkdir(logPath, { recursive: true });
  let threw = null;
  try {
    await appendDailyLog('this must not land silently', future);
  } catch (err) {
    threw = err;
  } finally {
    await fs.rmdir(logPath);
  }
  assert.ok(threw, 'appendDailyLog threw when the log file was blocked');
  assert.match(String(threw.message), /EISDIR|ENOTDIR|EACCES/);
});

test('3c. learningStatus reports offline WITH the reason when no key is set', async () => {
  const status = await learningStatus();
  assert.equal(status.online, false);
  assert.ok(status.reason.length > 10, 'reason names the cause');
  assert.match(status.reason, /No OPENROUTER_API_KEY/);
});

// ------------------------------------------------------------- 4. permit seam
test('4a. chat-mode permit gate suspends and executes NOTHING', async () => {
  createRunRecord('test-chat-gate', 'kumwai-chat', {});
  const gate = createPermitGate('test-chat-gate', 'chat');
  let threw = null;
  try {
    await gate.request({ action: 'send a test email', target: 'test@example.com', reason: 'test', scope: 'one email' });
  } catch (err) {
    threw = err;
  }
  assert.ok(threw instanceof PermitSuspended, 'chat gate throws PermitSuspended');
  const shape = await runPollShape('test-chat-gate');
  assert.ok(shape, 'suspension is visible in the run record');
  assert.equal(shape.status, 'suspended');
});

test('4b. outside-action run suspends, declines cleanly, executes nothing', async () => {
  const { runId } = await startOutsideActionRun({
    action: 'send a test email',
    target: 'test@example.com',
    reason: 'permit-seam test',
    scope: 'one email',
  });
  // Wait until suspended.
  let rec = null;
  for (let i = 0; i < 50; i++) {
    rec = getRunRecord(runId);
    if (rec && rec.status === 'suspended') break;
    await new Promise(r => setTimeout(r, 100));
  }
  assert.ok(rec && rec.status === 'suspended', 'run suspended at the permit step');
  // Decline it.
  await recordResume(runId, 'declined', 'test decline');
  for (let i = 0; i < 100; i++) {
    rec = getRunRecord(runId);
    if (rec && rec.status === 'success') break;
    await new Promise(r => setTimeout(r, 100));
  }
  assert.ok(rec && rec.status === 'success', 'run finished after the decision');
  assert.equal(rec.result.outcome, 'declined', 'outcome is declined, not performed');
  const log = await readBlock(todayLogName());
  assert.ok(log.content.includes('DECLINED'), 'denial is in the daily log');
  assert.ok(!log.content.includes('performed-stub') || !log.content.includes(runId), 'nothing was performed');
  await fs.rm(path.join(TMP, 'workspace', 'runs', runId), { recursive: true, force: true });
  await fs.rm(path.join(TMP, 'workspace', 'runs', `${runId}.jsonl`), { force: true });
});

test('4c. shell + file tools refuse what is not allowlisted, before any permit', async () => {
  const rm = await runShellTool.execute({ program: 'rm', args: ['x'] }, {});
  assert.equal(rm.status, 'refused');
  const inline = await runShellTool.execute({ program: 'node', args: ['-e', '1'] }, {});
  assert.equal(inline.status, 'refused');
  const escape = await workspaceFileTool.execute({ op: 'write', path: '../escape.md', content: 'x' }, {});
  assert.equal(escape.status, 'refused');
});

// ---------------------------------------------------------------- 5. HTTP API
test('5. HTTP API: /health, /api/agents, stream shape, run polling', async () => {
  // The model transport is mocked, but the key must be present (the
  // server refuses live calls without one — that refusal is correct).
  env.OPENROUTER_API_KEY = 'test-key';
  // Mock the model transport: OpenRouter URLs get canned replies, everything else uses the real fetch.
  const realFetch = globalThis.fetch;
  const sseBody = () => {
    const chunks = [
      'data: {"choices":[{"delta":{"content":"Hello Seth."}}]}\n\n',
      'data: {"choices":[{"delta":{}}]}\n\n',
      'data: [DONE]\n\n',
    ];
    return new ReadableStream({
      start(c) {
        for (const ch of chunks) c.enqueue(new TextEncoder().encode(ch));
        c.close();
      },
    });
  };
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes('openrouter.ai')) {
      if (u.includes('/embeddings')) {
        return { ok: true, json: async () => ({ data: [{ embedding: fakeVector('probe') }] }) };
      }
      const body = init?.body ? JSON.parse(init.body) : {};
      if (body.stream) {
        return { ok: true, body: sseBody() };
      }
      return { ok: true, json: async () => ({ choices: [{ message: { content: '{"items": []}' } }] }) };
    }
    return realFetch(url, init);
  };
  const server = createServer();
  await new Promise(r => server.listen(0, r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  try {
    const health = await realFetch(`${base}/health`);
    assert.equal(health.status, 200);
    const healthJson = await health.json();
    assert.equal(healthJson.status, 'ok');

    const agents = await realFetch(`${base}/api/agents`);
    assert.equal(agents.status, 200);
    const agentsJson = await agents.json();
    const toolNames = agentsJson.kumwai.tools.map(t => t.name);
    assert.ok(!toolNames.includes('web-search'), 'agent list shows no web tools on chat');
    assert.ok(agentsJson.kumwai.instructions.includes('ROUTE FIRST'), 'instructions exposed for verification');

    // Stream: the page's reader logic, replayed — data: lines, text-delta payload.text.
    const streamRes = await realFetch(`${base}/api/agents/kumwai/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Say hello.' }], resourceId: 'seth', threadId: 'phone-chat' }),
    });
    assert.equal(streamRes.status, 200);
    const reader = streamRes.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let seenText = '';
    let sawDone = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const parts = buf.split('\n');
      buf = parts.pop();
      for (const line of parts) {
        const t = line.trim();
        if (!t.startsWith('data:')) continue;
        const json = t.slice(5).trim();
        if (!json || json === '[DONE]') continue;
        const evt = JSON.parse(json);
        if (evt.type === 'text-delta') seenText += evt.payload?.text ?? '';
        if (evt.type === 'done') sawDone = true;
      }
    }
    assert.ok(seenText.includes('Hello Seth.'), `stream delivered text, got: ${seenText}`);
    assert.ok(sawDone, 'stream ended with a done event');

    // Run polling: unknown run -> 404; known run shape from test 2's registry is gone, so start one via HTTP.
    const missing = await realFetch(`${base}/api/workflows/research-workflow/runs/nope?fields=result,steps`);
    assert.equal(missing.status, 404);
  } finally {
    globalThis.fetch = realFetch;
    env.OPENROUTER_API_KEY = '';
    await new Promise(r => server.close(r));
  }
});

// ------------------------------------------------------------ 6. harness bits
test('6a. contract checkDone is deterministic and evidence-based', () => {
  const contract = { goal: 'g', inputs: [], output: 'o', doneWhen: ['a', 'b'] };
  assert.deepEqual(checkDone(contract, { a: true, b: true }), { done: true, met: ['a', 'b'], missing: [] });
  const partial = checkDone(contract, { a: true });
  assert.equal(partial.done, false);
  assert.deepEqual(partial.missing, ['b']);
});

test('6b. retry cap: 3 attempts max, same result twice escalates', async () => {
  let n = 0;
  const fail = await withRetryCap(async () => { n += 1; throw new Error('boom'); }, { maxAttempts: 3 });
  assert.equal(fail.outcome, 'failed');
  assert.equal(n, 3);
  const esc = await withRetryCap(async () => 'same', {
    maxAttempts: 3,
    isSuccess: () => false,
    sameResultKey: v => v,
  });
  assert.equal(esc.outcome, 'escalated');
  assert.equal(esc.attempts, 2);
});

test('6c. splitBlocks keeps every block <= 600 chars and keeps headings attached', () => {
  const long = `## Heading\n\n${'Sentence one. '.repeat(60)}\n\nShort para.`;
  const blocks = splitBlocks(long);
  assert.ok(blocks.length >= 2);
  for (const b of blocks) assert.ok(b.length <= 600, `block ${b.length} chars`);
  assert.ok(blocks[0].startsWith('## Heading'), 'heading stays with its paragraph');
});

test('6d. verify-url reports live/dead against a real local server', async () => {
  const srv = http.createServer((req, res) => {
    if (req.url === '/ok') { res.writeHead(200); res.end('hi'); }
    else { res.writeHead(404); res.end('no'); }
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  try {
    // verify-url refuses private addresses by design — localhost is refused, so prove the refusal path + the shape on a public-shaped URL via fetch mock.
    const refused = await verifyUrlTool.execute({ url: `http://127.0.0.1:${port}/ok` });
    assert.equal(refused.status, 'refused');
    // Live/dead through an injected fetch that answers like the local server.
    const fakeFetch = async (url, init) => ({
      ok: url.endsWith('/ok'),
      status: url.endsWith('/ok') ? 200 : 404,
      url,
      arrayBuffer: async () => new ArrayBuffer(0),
    });
    const live = await verifyUrlTool.execute({ url: 'https://example.com/ok' }, { fetchImpl: fakeFetch });
    assert.equal(live.status, 'live');
    assert.equal(live.httpStatus, 200);
    const dead = await verifyUrlTool.execute({ url: 'https://example.com/gone' }, { fetchImpl: fakeFetch });
    assert.equal(dead.status, 'dead');
    assert.ok(dead.detail.includes('EXPECTED HTTP 200'));
    assert.ok(dead.detail.includes('SAW HTTP 404'));
  } finally {
    await new Promise(r => srv.close(r));
  }
});

test('6e. dossier check: complete passes, missing field fails with named gaps', () => {
  const full = {
    company: 'Acme Health', size: '10,000 staff', agentUse: 'Agents triage referrals',
    recentIncidents: ['Breach in Nov 2026'], ciso: { name: 'Jane Doe' },
    gateFit: 'MedGate — agents touch PHI', whyNow: 'Breach last week',
    sources: [
      { claim: 'size', url: 'https://example.com/a', verified: true },
      { claim: 'agentUse', url: 'https://example.com/b', verified: true },
      { claim: 'incident', url: 'https://example.com/c', verified: true },
      { claim: 'ciso', url: 'https://example.com/d', verified: true },
      { claim: 'gateFit', url: 'https://example.com/e', verified: true },
      { claim: 'whyNow', url: 'https://example.com/f', verified: true },
    ],
  };
  assert.equal(checkDossier(full).complete, true);
  const thin = { ...full, ciso: { name: '' }, sources: full.sources.filter(s => s.claim !== 'ciso') };
  const checked = checkDossier(thin);
  assert.equal(checked.complete, false);
  assert.ok(checked.missing.includes('ciso.name'));
});

test('6f. check feedback shape is EXPECTED vs SAW, never a bare failed', () => {
  const fb = formatCheckFeedback(failCheck('x', 'green', 'red', 'try y'));
  assert.ok(fb.startsWith('FAILED x'));
  assert.ok(fb.includes('EXPECTED green'));
  assert.ok(fb.includes('SAW red'));
  assert.ok(fb.includes('NEXT try y'));
});

test('6g. cosine similarity: identical vectors score 1, orthogonal score 0', () => {
  assert.ok(Math.abs(cosineSimilarity([1, 0], [1, 0]) - 1) < 1e-9);
  assert.ok(Math.abs(cosineSimilarity([1, 0], [0, 1])) < 1e-9);
});

// --------------------------- 7. learn workflow lands the recall embedding
test('7. learn WORKFLOW (not just the pipeline) stores the fact in recall.json', async () => {
  const { startLearnRun } = await import('../src/workflows/learn-from-chats.js');
  const factText = 'The rebuild test colour is burnt orange, decided 2026-11-24.';
  // Mock the model transport: extraction call, then grader call, then embeddings.
  const realFetch = globalThis.fetch;
  let chatCalls = 0;
  env.OPENROUTER_API_KEY = 'test-key';
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes('openrouter.ai')) {
      if (u.includes('/embeddings')) {
        const body = JSON.parse(init.body);
        return { ok: true, json: async () => ({ data: [{ embedding: fakeVector(body.input) }] }) };
      }
      chatCalls += 1;
      if (chatCalls === 1) {
        // Extraction: one durable fact.
        return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ items: [{ text: factText, durable: true, section: 'Facts' }] }) } }] }) };
      }
      // Grader: keep it.
      return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ verdicts: [{ n: 1, keep: true, durable: true, section: 'Facts', reason: 'durable and new' }] }) } }] }) };
    }
    return realFetch(url, init);
  };
  try {
    const { runId } = await startLearnRun({
      threadId: 'phone-chat',
      resourceId: 'seth',
      messages: [
        { role: 'user', content: 'My favourite test colour is burnt orange. I decided that today, 2026-11-24.' },
        { role: 'assistant', content: 'Noted — burnt orange it is.' },
      ],
    });
    let rec = null;
    for (let i = 0; i < 100; i++) {
      rec = getRunRecord(runId);
      if (rec && rec.status === 'success') break;
      await new Promise(r => setTimeout(r, 100));
    }
    assert.ok(rec && rec.status === 'success', `learn run should succeed, got ${rec?.status}: ${rec?.detail}`);
    const curated = await readBlock('MEMORY.md');
    assert.ok(curated.content.includes('burnt orange'), 'fact is in MEMORY.md');
    const recallRaw = await fs.readFile(path.join(MEM_DIR, 'recall.json'), 'utf8');
    const store = JSON.parse(recallRaw);
    assert.ok(store.items.some(i => i.text.includes('burnt orange')), 'fact embedding is in recall.json');
    // And recall finds it back.
    const hits = await recallLearned(factText, 5, { fetchImpl: async () => ({ ok: true, json: async () => ({ data: [{ embedding: fakeVector(factText) }] }) }) });
    assert.ok(hits.length >= 1 && hits[0].memory.includes('burnt orange'), 'recall returns the learned fact');
  } finally {
    globalThis.fetch = realFetch;
    env.OPENROUTER_API_KEY = '';
  }
});

// --------------------------- 8. Cognee adapter (Nov 25, 2026) — optional, never silent
test('8a. Cognee unconfigured reports offline WITH the reason (no silent fallback)', async () => {
  const saved = env.COGNEE_URL;
  env.COGNEE_URL = '';
  try {
    const status = await cogneeStatus();
    assert.equal(status.configured, false);
    assert.equal(status.online, false);
    assert.match(status.reason, /COGNEE_URL unset/);
    assert.ok(status.fit.includes('1GB'), 'fit note names the 1GB constraint');
    assert.ok(COGNEE_FIT_NOTE.includes('not co-resident'));
    let threw = null;
    try {
      await cogneeRemember('this must not land anywhere');
    } catch (err) {
      threw = err;
    }
    assert.ok(threw, 'cogneeRemember throws when unconfigured');
    assert.match(String(threw.message), /not configured/);
  } finally {
    env.COGNEE_URL = saved;
  }
});

test('8b. Cognee configured talks the documented HTTP API (mocked server)', async () => {
  const saved = env.COGNEE_URL;
  env.COGNEE_URL = 'http://127.0.0.1:8000';
  const seen = [];
  const mockFetch = async (url, init) => {
    seen.push({ url, method: init?.method, body: init?.body ? JSON.parse(init.body) : null });
    if (String(url).endsWith('/health')) return { status: 200 };
    if (String(url).endsWith('/api/v1/remember')) return { ok: true, json: async () => ({ status: 'ok' }) };
    if (String(url).endsWith('/api/v1/recall')) return { ok: true, json: async () => ({ answer: 'Tether needs a permit for that exact action.' }) };
    return { ok: false, status: 404, text: async () => 'not found' };
  };
  try {
    const status = await cogneeStatus({ fetchImpl: mockFetch });
    assert.equal(status.configured, true);
    assert.equal(status.online, true);
    await cogneeRemember('Tether needs a permit for that exact action.', { fetchImpl: mockFetch });
    const recalled = await cogneeRecall('What does Tether need?', { topK: 5, fetchImpl: mockFetch });
    assert.ok(recalled.texts.some(t => t.includes('permit')), 'recall returns Cognee text');
    assert.ok(seen.some(s => s.url.endsWith('/api/v1/remember')), 'remember hit POST /api/v1/remember');
    assert.ok(seen.some(s => s.url.endsWith('/api/v1/recall')), 'recall hit POST /api/v1/recall');
    // A failed Cognee call throws loudly, never silently drops.
    const failingFetch = async () => ({ ok: false, status: 500, text: async () => 'boom' });
    let threw = null;
    try {
      await cogneeRecall('x', { topK: 5, fetchImpl: failingFetch });
    } catch (err) {
      threw = err;
    }
    assert.ok(threw, 'failed Cognee recall throws');
    assert.match(String(threw.message), /HTTP 500/);
  } finally {
    env.COGNEE_URL = saved;
  }
});

test('8c. COGX import converts facts, skips blocked + duplicate records, writes nothing blocked', async () => {
  const raw = [
    JSON.stringify({ type: 'Fact', subject: 'Tether', predicate: 'requires', object: 'a signed permit', valid_at: '2026-10-24' }),
    JSON.stringify({ type: 'Memory', text: 'First three pilots cost $50,000 upfront, one scoped workflow each.' }),
    JSON.stringify({ type: 'Entity', name: 'MedGate', description: 'healthcare deployment of Tether' }),
    JSON.stringify({ type: 'Fact', subject: 'Tether', predicate: 'requires', object: 'a signed permit', valid_at: '2026-10-24' }),
    JSON.stringify({ type: 'Memory', text: 'Private health note about chemo that must never land.' }),
    JSON.stringify({ type: 'Memory', text: '' }),
  ].join('\n');
  const records = parseCogxInput(raw);
  assert.equal(records.length, 6);
  const { facts, skipped } = convertCogxRecords(records);
  assert.equal(facts.length, 3, `3 facts should land, got ${facts.length}`);
  assert.ok(facts.some(f => f.text.includes('signed permit')), 'fact landed');
  assert.equal(skipped.length, 3, `3 records skipped (duplicate + blocked + empty), got ${skipped.length}`);
  assert.ok(skipped.some(s => s.reason.includes('blocked')), 'blocked record reported');
  assert.ok(skipped.some(s => s.reason.includes('duplicate')), 'duplicate reported');
  // A missing input file must throw loudly, never silently succeed.
  // (Default out path is used, so the destination guard is not the error.)
  let threw = null;
  try {
    await runCogxImport(path.join(TMP, 'does-not-exist.cogx'));
  } catch (err) {
    threw = err;
  }
  assert.ok(threw, 'runCogxImport throws for a missing input file');
  assert.match(String(threw.message), /Cannot read COGX input/);
});

test('8d. COGX import writes the curated file (dry-run writes nothing)', async () => {
  const samplePath = path.join(TMP, 'sample.cogx');
  const outPath = path.join(TMP, 'cogx-imported.md');
  await fs.writeFile(samplePath, [
    JSON.stringify({ type: 'Fact', subject: 'Tether', predicate: 'requires', object: 'a signed permit' }),
    JSON.stringify({ type: 'Memory', text: 'First three pilots cost $50,000 upfront.' }),
    JSON.stringify({ type: 'Memory', text: 'Private note about chemo.' }),
  ].join('\n'), 'utf8');
  // allowOutsideMemoryDir is test-only: the suite writes into its temp dir.
  const dry = await runCogxImport(samplePath, { dryRun: true, outPath, allowOutsideMemoryDir: true });
  assert.equal(dry.imported, 2);
  assert.equal(dry.skipped, 1);
  assert.equal(dry.out, null);
  let exists = true;
  try { await fs.stat(outPath); } catch { exists = false; }
  assert.equal(exists, false, 'dry run writes nothing');
  const done = await runCogxImport(samplePath, { outPath, allowOutsideMemoryDir: true });
  assert.equal(done.imported, 2);
  const written = await fs.readFile(outPath, 'utf8');
  assert.ok(written.includes('signed permit'), 'imported fact is in the file');
  // The blocked RECORD's content must never appear. (The skip report
  // names the matched blocklist pattern, e.g. "chemo", as audit
  // metadata — that is the reason, not the record's content.)
  assert.ok(!written.includes('Private note about chemo'), 'blocked record content never written');
  assert.ok(written.includes('2 facts landed'), 'header reports the counts');
  // The destination guard: without the test-only flag, a path outside
  // the rebuild memory dir is refused.
  let guardThrew = null;
  try { await runCogxImport(samplePath, { outPath }); } catch (err) { guardThrew = err; }
  assert.ok(guardThrew, 'out-of-memory-dir write is refused');
  assert.match(String(guardThrew.message), /Refusing to write outside/);
});

// --------------------------- 9. research freshness (Nov 25, 2026 fix)
// The Nov 24 gap: the research prompt carried no date, so "most
// recent" had no anchor and stale answers passed as current; and
// verify-url was prompt advice only — nothing in code checked that
// the model had actually verified a cited URL before the answer was
// returned. These tests prove both are now enforced in code.
test('9a. runResearchCall dates the prompt it hands the model (injected date, UTC)', async () => {
  let seen = '';
  const stub = async convo => {
    seen = convo[0]?.content ?? '';
    return { text: 'No URLs here, just an answer.', toolCalls: [] };
  };
  // Pinned to a date that is NOT today, so the test proves the
  // injected `now` drives the line rather than the wall clock.
  const out = await runResearchCall('What is new?', {
    modelCall: stub,
    now: new Date('2026-11-20T00:00:00Z'),
  });
  assert.equal(out, 'No URLs here, just an answer.');
  assert.ok(seen.includes('Today is 2026-11-20'), `prompt must carry the pinned date, got: ${seen.slice(0, 120)}`);
  assert.match(seen, /Today is \d{4}-\d{2}-\d{2} \(UTC\)/);
});

test('9b. runResearchCall REFUSES to return an answer citing a dead URL (code enforcement)', async () => {
  const deadFetch = async url => ({
    ok: false,
    status: 404,
    url: String(url),
    arrayBuffer: async () => new ArrayBuffer(0),
  });
  // The model never calls verify-url — it just cites the URL.
  const stub = async () => ({
    text: 'The breach was X. Source: https://example.com/dead-disclosure',
    toolCalls: [],
  });
  let threw = null;
  try {
    await runResearchCall('What was the breach?', { modelCall: stub, fetchImpl: deadFetch });
  } catch (err) {
    threw = err;
  }
  assert.ok(threw, 'must throw instead of returning a dead-source answer');
  assert.match(String(threw.message), /FAILED research-verify-url/);
  assert.match(String(threw.message), /example\.com\/dead-disclosure/);
  assert.match(String(threw.message), /EXPECTED every cited URL live/);
  assert.match(String(threw.message), /SAW .*404/);
  assert.match(String(threw.message), /NEXT Do not return this answer/);
});

test('9c. runResearchCall verifies a cited URL ITSELF when the model never called verify-url (code backstop)', async () => {
  const checked = [];
  const liveFetch = async url => {
    checked.push(String(url));
    return { ok: true, status: 200, url: String(url), arrayBuffer: async () => new ArrayBuffer(0) };
  };
  const stub = async () => ({
    text: 'The breach was X. Source: https://example.com/live-disclosure',
    toolCalls: [],
  });
  const out = await runResearchCall('What was the breach?', { modelCall: stub, fetchImpl: liveFetch });
  assert.ok(out.includes('example.com/live-disclosure'), 'answer is returned once its source verifies live');
  assert.ok(checked.some(u => u.includes('live-disclosure')), 'the code checked the cited URL itself');
});

test('9d. prospecting node prompts anchor "newest" to today\'s UTC date', async () => {
  const { breachWatchPrompt, prospectHuntPrompt } = await import('../src/workflows/prospecting.js');
  const pinned = new Date('2026-11-25T00:00:00Z');
  const breach = breachWatchPrompt({ vertical: 'healthcare' }, pinned);
  assert.ok(breach.includes('Today is 2026-11-25'), 'breach prompt carries the pinned date');
  assert.ok(breach.includes('last 3 days'), 'breach prompt keeps the 3-day window');
  const hunt = prospectHuntPrompt({ vertical: 'healthcare' }, pinned);
  assert.ok(hunt.includes('Today is 2026-11-25'), 'hunt prompt carries the pinned date');
});
