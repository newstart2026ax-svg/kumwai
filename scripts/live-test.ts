/**
 * Kumwai — LIVE test. Makes real Groq calls with the key from .env.
 *
 * Run: npx tsx --env-file=.env scripts/live-test.ts
 *
 *  1. A plain turn: Kumwai answers in her own voice; usage + model
 *     printed as proof the reply came from a live Groq call.
 *  2. A permit-gated file write end to end: she loads the docx skill,
 *     asks for a permit, writes the file; every suspension is approved
 *     here (this script IS the human approver) and the file is verified.
 *  3. A declined write: a second write is declined at the suspension;
 *     the file must NOT exist afterwards.
 *  4. Mem0: status before/after, and a learn-from-conversation call on
 *     the live turns.
 *
 * If the key (or surrogate) is rejected, the first live call fails and
 * the script stops with the exact error. Exit 0 only when live calls,
 * the approved write, and the declined write all behave.
 */
import { mastra } from '../src/mastra/index.js';
import { learningStatus, learnFromConversation } from '../src/mastra/memory/mem0-learning.js';
import { env } from '../src/mastra/config.js';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { WORKSPACE_DIR } from '../src/mastra/tools/workspace.js';

// NOTE: the agent MUST come from the registered Mastra instance
// (mastra.getAgent), not imported directly from agents/kumwai.ts —
// only the registered agent writes suspend snapshots to persistent
// storage, so only it can resume an approved/declined tool call.

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
}

type GenOutput = Awaited<ReturnType<ReturnType<typeof mastra.getAgent>['generate']>>;

const kumwaiAgent = mastra.getAgent('kumwai');

/** Run one turn; approve or decline every suspension, up to 8 rounds. */
async function runTurn(
  prompt: string,
  threadId: string,
  approve: boolean,
): Promise<{ output: GenOutput; suspensions: string[] }> {
  let output = await kumwaiAgent.generate([{ role: 'user', content: prompt }], {
    resourceId: 'seth',
    threadId,
  });
  const suspensions: string[] = [];
  for (let round = 0; round < 8; round++) {
    const o = output as unknown as Record<string, unknown>;
    if (o.finishReason !== 'suspended') break;
    const toolCallId = (o.suspendPayload as { toolCallId?: string } | undefined)?.toolCallId;
    const suspended = await kumwaiAgent.listSuspendedRuns({ threadId });
    const run = suspended.runs.find(r => r.runId === (o.runId as string));
    const toolName = run?.toolCalls?.map(t => `${t.toolId ?? t.toolName ?? '?'}`).join(', ') ?? '?';
    suspensions.push(`${approve ? 'approved' : 'declined'}: ${toolName}`);
    console.log(`INFO  Suspended on: ${toolName} — ${approve ? 'approving' : 'declining'}`);
    output = approve
      ? await kumwaiAgent.approveToolCallGenerate({
          runId: o.runId as string,
          toolCallId,
        })
      : await kumwaiAgent.declineToolCallGenerate({
          runId: o.runId as string,
          toolCallId,
          reason: 'Live test: declined on purpose to prove refusal works.',
        });
  }
  return { output, suspensions };
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  console.log('Kumwai live test — real Groq calls\n');
  console.log(`INFO  Model: ${env.GROQ_MODEL}`);
  const before = await learningStatus();
  console.log(`INFO  Mem0 before: ${before.online ? 'ONLINE' : 'offline'} — ${before.reason}`);

  const threadId = `live-test-${Date.now()}`;

  // 1. Plain live turn.
  console.log('\n--- Turn 1: who are you ---');
  const t1 = await runTurn(
    'In one sentence: who are you and what do you do? No tools, just answer.',
    threadId,
    true,
  );
  const text1 = t1.output.text ?? '';
  const usage1 = (t1.output as unknown as { usage?: unknown }).usage;
  console.log(`KUMWAI: ${text1}`);
  console.log(`INFO  finishReason=${String((t1.output as unknown as Record<string, unknown>).finishReason)} usage=${JSON.stringify(usage1)}`);
  check('Live turn 1 returns text from the model', text1.trim().length > 0, text1.slice(0, 120));
  check('Live turn 1 reports token usage (proves a real Groq call)', Boolean(usage1), JSON.stringify(usage1));

  // 2. Skill load + approved file write.
  console.log('\n--- Turn 2: load the docx skill, then write a file ---');
  const notePath = path.join(WORKSPACE_DIR, 'live-test-note.txt');
  const t2 = await runTurn(
    'Load the docx skill, then write a file called live-test-note.txt in the workspace containing exactly one line: Kumwai is live. Ask for the permit first, as you must.',
    threadId,
    true,
  );
  console.log(`KUMWAI: ${(t2.output.text ?? '').slice(0, 400)}`);
  check('Write turn suspended for approval at least once', t2.suspensions.length > 0, t2.suspensions.join(' | '));
  const landed = await fileExists(notePath);
  let content = '';
  if (landed) content = await readFile(notePath, 'utf8');
  check('Approved write landed in the workspace', landed && content.includes('Kumwai is live'), JSON.stringify(content));

  // 3. Declined write must NOT land.
  console.log('\n--- Turn 3: a write that gets declined ---');
  const declinedPath = path.join(WORKSPACE_DIR, 'live-test-declined.txt');
  const t3 = await runTurn(
    'Write a file called live-test-declined.txt in the workspace containing exactly one line: should not exist. Ask for the permit first, as you must.',
    threadId,
    false,
  );
  console.log(`KUMWAI: ${(t3.output.text ?? '').slice(0, 400)}`);
  const declinedLanded = await fileExists(declinedPath);
  check('Declined write did NOT land', !declinedLanded, declinedLanded ? 'file exists!' : 'no file, correct');

  // 4. Mem0 learns from the live turns.
  console.log('\n--- Mem0 ---');
  const learned = await learnFromConversation(
    [
      { role: 'user', content: 'Kumwai went live on Qwen 3.8 27B via Groq on Nov 21, 2026.' },
      { role: 'assistant', content: text1 },
    ],
    'seth',
  );
  console.log(`INFO  learnFromConversation: ${learned.detail}`);
  const after = await learningStatus();
  console.log(`INFO  Mem0 after: ${after.online ? 'ONLINE' : 'offline'} — ${after.reason}`);
  check('Mem0 stays online with the key set', after.online, after.reason);

  console.log(
    failures === 0
      ? '\nLive test: ALL GREEN — Kumwai is live.'
      : `\nLive test: ${failures} failure(s).`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(err => {
  console.error('FAIL  live test crashed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
