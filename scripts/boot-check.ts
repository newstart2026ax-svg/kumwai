/**
 * Kumwai — fast boot check.
 *
 * Verifies the scaffold loads and the pieces are wired, with NO model
 * calls and NO embedding downloads. Run: npx tsx scripts/boot-check.ts
 *
 * Checks:
 *  1. Mastra instance loads; agent + workflow registered.
 *  2. Agent has all 10 tools, including the permit seam, teach stub,
 *     load-skill, and the file + shell execution tools. The 4 document
 *     skills are discoverable via the loader.
 *  2b. Permit gates hold: file writes require approval, reads/list do
 *     not; every shell command requires approval. Invalid calls
 *     (path escape, non-allowlisted program) are refused. A safe
 *     dry-run round-trips a file write/read and a shell command.
 *  3. Block memory works: seed blocks exist, keyword search finds them.
 *  4. Mem0 learning layer status (offline without GROQ_API_KEY — expected).
 *  5. Model key presence reported honestly.
 *
 * NOTE on direct tool calls below: calling a tool's `.execute()` runs its
 * validation logic but BYPASSES the Mastra requireApproval suspension —
 * the gate is tested separately by invoking the requireApproval
 * predicates. In production the agent runtime suspends before execute.
 *
 * Exit 0 when everything that can work without a key works.
 * Exit 1 when the scaffold itself is broken.
 */
import { mastra } from '../src/mastra/index.js';
import { kumwaiAgent } from '../src/mastra/agents/kumwai.js';
import { listBlocks, searchBlocks } from '../src/mastra/memory/blocks.js';
import { listSkills, loadSkill } from '../src/mastra/skills/loader.js';
import { workspaceFileTool } from '../src/mastra/tools/files.js';
import { runShellTool } from '../src/mastra/tools/shell.js';
import { WORKSPACE_DIR } from '../src/mastra/tools/workspace.js';
import { learningStatus } from '../src/mastra/memory/mem0-learning.js';
import { env, hasModelKey } from '../src/mastra/config.js';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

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
    'loadSkill',
    'readBlock',
    'recordMemory',
    'requestTetherPermit',
    'runShell',
    'searchMemory',
    'teachAgent',
    'workspaceFile',
  ];
  check('Agent has all 10 tools', expected.every(t => toolNames.includes(t)), toolNames.join(', '));
  const permit = tools.requestTetherPermit as { requireApproval?: boolean } | undefined;
  check('Permit tool requires approval (the Tether seam)', permit?.requireApproval === true);

  // 2c. Execution-tool gates: the requireApproval predicates themselves.
  const fileGate = workspaceFileTool.requireApproval as
    | ((input: { op: string }) => boolean)
    | undefined;
  check(
    'File tool gates writes only (reads/lists need no permit)',
    typeof fileGate === 'function' &&
      fileGate({ op: 'write' }) === true &&
      fileGate({ op: 'read' }) === false &&
      fileGate({ op: 'list' }) === false,
  );
  check('Shell tool gates every command', runShellTool.requireApproval === true);

  // 2d. Execution-tool refusals (direct .execute() — validates logic;
  // the suspension gate is covered by 2c above).
  const traversal = await workspaceFileTool.execute({ op: 'write', path: '../escape.txt', content: 'x' });
  check('File write escaping workspace is refused', traversal.status === 'refused', traversal.detail ?? '');
  const blocked = await runShellTool.execute({ program: 'curl', args: ['https://example.com'] });
  check('Non-allowlisted shell program is refused', blocked.status === 'refused', blocked.detail ?? '');
  const inlineCode = await runShellTool.execute({ program: 'python3', args: ['-c', 'print(1)'] });
  check('Inline python -c is refused', inlineCode.status === 'refused', inlineCode.detail ?? '');

  // 2e. Safe dry-run: file write/read roundtrip + shell command, in a
  // temp dir under workspace/ (cleaned up after).
  const tmpDir = path.join(WORKSPACE_DIR, '.boot-check-tmp');
  try {
    await mkdir(tmpDir, { recursive: true });
    const wrote = await workspaceFileTool.execute({
      op: 'write',
      path: '.boot-check-tmp/roundtrip.txt',
      content: 'kumwai boot check',
    });
    const read = await workspaceFileTool.execute({ op: 'read', path: '.boot-check-tmp/roundtrip.txt' });
    check(
      'File write/read roundtrip works',
      wrote.status === 'written' && read.status === 'read' && read.content === 'kumwai boot check',
    );
    await writeFile(path.join(tmpDir, 'hello.js'), 'console.log("hello from kumwai");\n');
    const ran = await runShellTool.execute({ program: 'node', args: ['.boot-check-tmp/hello.js'] });
    check('Shell runs an allowlisted script', ran.status === 'ok' && (ran.stdout ?? '').includes('hello from kumwai'), `exit=${ran.exitCode}`);
    const pwd = await runShellTool.execute({ program: 'pwd', args: [] });
    check('Shell pwd runs inside workspace', pwd.status === 'ok' && (pwd.stdout ?? '').trim() === WORKSPACE_DIR, (pwd.stdout ?? '').trim());
    const skillsLs = await runShellTool.execute({ program: 'ls', args: ['skills/docx'] });
    check(
      'Shell ls reaches the vendored skill scripts (skills/ resolves from project root)',
      skillsLs.status === 'ok' && (skillsLs.stdout ?? '').includes('SKILL.md'),
      (skillsLs.stdout ?? '').trim().split('\n').slice(0, 3).join(', '),
    );
    // Cleanup with plain fs (the tools have no delete op by design).
    await rm(tmpDir, { recursive: true, force: true });
    check('Dry-run temp dir cleaned up', true);
    // The roundtrip file must be gone too (it lived in the temp dir).
    let gone = false;
    try {
      await readFile(path.join(tmpDir, 'roundtrip.txt'));
    } catch {
      gone = true;
    }
    check('Dry-run roundtrip file removed', gone);
  } catch (err) {
    check('File/shell dry-run', false, String(err));
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }

  // 2b. Skills discoverable
  const skills = await listSkills();
  const skillNames = skills.map(s => s.name).sort();
  check(
    'All 4 document skills discoverable',
    ['docx', 'pdf', 'pptx', 'xlsx'].every(s => skillNames.includes(s)),
    skillNames.join(', '),
  );
  const pptx = await loadSkill('pptx');
  check('pptx skill loads whole', Boolean(pptx?.content.includes('pptxgenjs')), `${pptx?.scripts.length ?? 0} vendored scripts`);
  const missing = await loadSkill('not-a-skill');
  check('Unknown skill fails cleanly', missing === null);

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
