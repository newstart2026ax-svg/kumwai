/**
 * Kumwai — fast boot check.
 *
 * Verifies the scaffold loads and the pieces are wired, with NO model
 * calls and NO embedding downloads. Run: npx tsx scripts/boot-check.ts
 *
 * Checks:
 *  1. Mastra instance loads; agent + workflow registered.
 *  2. Agent has all 7 tools, including the permit seam and teach stub.
 *  3. Block memory works: seed blocks exist, keyword search finds them.
 *  4. Mem0 learning layer status (offline without GROQ_API_KEY — expected).
 *  5. Model key presence reported honestly.
 *
 * Exit 0 when everything that can work without a key works.
 * Exit 1 when the scaffold itself is broken.
 */
import { mastra } from '../src/mastra/index.js';
import { kumwaiAgent } from '../src/mastra/agents/kumwai.js';
import { listBlocks, searchBlocks } from '../src/mastra/memory/blocks.js';
import { learningStatus } from '../src/mastra/memory/mem0-learning.js';
import { env, hasModelKey } from '../src/mastra/config.js';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
}

async function main() {
  console.log('Kumwai boot check — fast, no model calls\n');

  // 1. Mastra instance + registrations
  const agent = mastra.getAgent('kumwai');
  check('Mastra instance loads', Boolean(mastra));
  check('Agent "kumwai" registered', agent?.id === 'kumwai', agent?.name);
  const workflow = mastra.getWorkflow('outsideActionWorkflow');
  check('Workflow "outsideActionWorkflow" registered', Boolean(workflow));

  // 2. Tools
  const tools = await kumwaiAgent.listTools();
  const toolNames = Object.keys(tools).sort();
  const expected = [
    'learnFromConversation',
    'listMemoryBlocks',
    'readBlock',
    'recordMemory',
    'requestTetherPermit',
    'searchMemory',
    'teachAgent',
  ];
  check('Agent has all 7 tools', expected.every(t => toolNames.includes(t)), toolNames.join(', '));
  const permit = tools.requestTetherPermit as { requireApproval?: boolean } | undefined;
  check('Permit tool requires approval (the Tether seam)', permit?.requireApproval === true);

  // 3. Block memory
  const blocks = await listBlocks();
  check('Seed blocks exist', blocks.length >= 4, `${blocks.length} blocks`);
  const hits = await searchBlocks('Kumwai memory blocks');
  check('Block search finds the seed content', hits.length > 0, `${hits.length} hits, top: ${hits[0]?.block.path ?? 'none'}`);

  // 4. Mem0 status
  const status = await learningStatus();
  console.log(`INFO  Mem0 learning layer: ${status.online ? 'ONLINE' : 'offline'} — ${status.reason}`);
  check('Mem0 reports its status honestly', status.online === hasModelKey);

  // 5. Model key
  console.log(`INFO  Model: ${env.GROQ_MODEL}`);
  console.log(
    hasModelKey
      ? 'INFO  GROQ_API_KEY is set — live Llama calls can proceed.'
      : 'INFO  GROQ_API_KEY is NOT set — live Llama calls are blocked until Seth supplies the key. This is expected.',
  );

  console.log(failures === 0 ? '\nBoot check: all green (within no-key limits).' : `\nBoot check: ${failures} failure(s).`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(err => {
  console.error('FAIL  boot check crashed:', err);
  process.exit(1);
});
