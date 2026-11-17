/**
 * Kumwai — deep smoke test.
 *
 * Exercises the paths the fast boot check does not:
 *  1. FastEmbed warms up (downloads the local ONNX model on first run).
 *  2. Mastra Memory saves messages and recalls them semantically.
 *  3. The outside-action workflow suspends at the permit step and resumes
 *     on approval, ending in the stub outcome; and a declined run ends
 *     in "declined" with the denial recorded.
 *  4. The teach-agent stub refuses, as designed.
 *
 * Still NO live Llama calls and NO gate calls. Run: npx tsx scripts/smoke-test.ts
 */
import { mastra } from '../src/mastra/index.js';
import { kumwaiMemory } from '../src/mastra/agents/kumwai.js';
import { teachAgentTool } from '../src/mastra/tools/teach.js';
import { learningStatus } from '../src/mastra/memory/mem0-learning.js';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
}

async function main() {
  console.log('Kumwai smoke test — deep, still no model or gate calls\n');

  // 1 + 2. Memory: save + semantic recall (warms FastEmbed on first run).
  const threadId = `smoke-${Date.now()}`;
  const now = new Date();
  try {
    // The thread row must exist before messages/recall can find it.
    await kumwaiMemory.saveThread({
      thread: { id: threadId, resourceId: 'seth', title: 'smoke test', createdAt: now, updatedAt: now },
    });
    await kumwaiMemory.saveMessages({
      messages: [
        {
          id: 'smoke-1',
          role: 'user',
          content: 'Kumwai stores memory in blocks, one block per person, day, or project.',
          threadId,
          resourceId: 'seth',
          createdAt: now,
          type: 'text',
        },
        {
          id: 'smoke-2',
          role: 'assistant',
          content: 'Noted. Blocks make search hit a block, not a haystack.',
          threadId,
          resourceId: 'seth',
          createdAt: now,
          type: 'text',
        },
      ],
    });
    check('Mastra Memory saved messages (FastEmbed warmed)', true);
  } catch (err) {
    check('Mastra Memory saved messages (FastEmbed warmed)', false, String(err));
  }

  try {
    const recalled = await kumwaiMemory.recall({
      threadId,
      resourceId: 'seth',
      vectorSearchString: 'how does Kumwai store memory',
    });
    const found = recalled.messages.some(m =>
      (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).includes('blocks'),
    );
    check('Semantic recall returns the stored message', found, `${recalled.messages.length} message(s) recalled`);
  } catch (err) {
    check('Semantic recall returns the stored message', false, String(err));
  }

  // 3. Workflow: approve path.
  const workflow = mastra.getWorkflow('outsideActionWorkflow');
  try {
    const run = await workflow.createRun();
    const started = await run.start({
      inputData: {
        action: 'send a test note to Seth',
        target: 'seth',
        reason: 'smoke test of the permit flow',
        scope: 'one test note, nothing else',
      },
    });
    const suspended = started.status === 'suspended';
    check('Workflow suspends at the permit step', suspended, `status=${started.status}`);
    if (suspended) {
      const resumed = await run.resume({
        step: 'await-permit',
        resumeData: { decision: 'approved', note: 'smoke test approval' },
      });
      const outcome = (resumed as { result?: { outcome?: string } }).result?.outcome;
      check('Approved run ends in performed-stub', outcome === 'performed-stub', `outcome=${outcome}`);
    }
  } catch (err) {
    check('Workflow approve path', false, String(err));
  }

  // 3b. Workflow: decline path.
  try {
    const run = await workflow.createRun();
    const started = await run.start({
      inputData: {
        action: 'send a test note to Seth',
        target: 'seth',
        reason: 'smoke test of the decline path',
        scope: 'one test note, nothing else',
      },
    });
    if (started.status === 'suspended') {
      const resumed = await run.resume({
        step: 'await-permit',
        resumeData: { decision: 'declined', note: 'smoke test decline' },
      });
      const outcome = (resumed as { result?: { outcome?: string } }).result?.outcome;
      check('Declined run ends in declined', outcome === 'declined', `outcome=${outcome}`);
    } else {
      check('Declined run ends in declined', false, `never suspended (status=${started.status})`);
    }
  } catch (err) {
    check('Workflow decline path', false, String(err));
  }

  // 4. Teach stub refuses.
  try {
    const result = await teachAgentTool.execute({
      targetAgent: 'test-agent',
      topic: 'blocks',
      lessonBlock: 'memory/lessons/x.md',
    });
    check('Teach-agent stub refuses as designed', result.status === 'not-implemented', result.status);
  } catch (err) {
    check('Teach-agent stub refuses as designed', false, String(err));
  }

  const status = await learningStatus();
  console.log(`\nINFO  Mem0 learning layer: ${status.online ? 'ONLINE' : 'offline'} — ${status.reason}`);
  console.log(
    failures === 0
      ? '\nSmoke test: all green (within no-key, no-gate limits).'
      : `\nSmoke test: ${failures} failure(s).`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(err => {
  console.error('FAIL  smoke test crashed:', err);
  process.exit(1);
});
