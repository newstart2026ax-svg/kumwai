/**
 * Kumwai — shell tool (run-shell).
 *
 * Run ONE program with arguments — no shell, no pipes, no redirects, no
 * `&&`, no `;`. Commands go through `execFile` (argv, never a shell
 * string), so there is no shell injection by construction.
 *
 * STRICT ALLOWLIST (anything else is refused, never executed):
 *   python3, node      — first arg must be a script file inside
 *                         workspace/ or skills/ (the vendored skill
 *                         scripts). Inline code (-c, -e, --eval) and
 *                         -m module runs are blocked.
 *   npx, npm, pip      — installs and package runs. npm is limited to
 *                         install/ci/ls/list/show/view; pip to
 *                         install/list/show/check.
 *   libreoffice        — headless convert/render for document QA.
 *   ls, cat, pwd       — read-only. Path args must stay inside
 *                         workspace/ or skills/.
 * BLOCKED, always: curl, wget, ssh, nc, rm, mv, cp, chmod, bash, sh,
 * and everything else not on the list.
 *
 * Confinement: cwd is always workspace/. Output capped at 64 KiB per
 * stream. Timeout 30s default, 120s max.
 *
 * PERMIT GATING — what is enforced, and what is still a stub:
 *  - ENFORCED: EVERY command suspends the run for human approval, via
 *    Mastra `requireApproval: true`. The run cannot execute anything
 *    until a human approves it; a decline stops it. That suspension IS
 *    the Tether permit seam in this scaffold.
 *  - STUBBED: the approval is a human tap, not a live Tether permit
 *    from gate.shaethonai.com. There is no permit token checked inside
 *    `execute` — a direct `.execute()` call bypasses the suspension, as
 *    it does for every tool in this scaffold. Live gate wiring is a
 *    later, separately authorized step. Do not claim otherwise.
 *  - RESIDUAL RISK (say it plainly): this is NOT a sandbox. The
 *    allowlist narrows what can be asked for, but a permitted script
 *    can read process environment and can write inside the workspace.
 *    `npx`/`npm`/`pip` can fetch packages. The human approving a
 *    command is the control — review what it does before approving.
 *    The agent instructions require Kumwai to use request-tether-permit
 *    before any shell call as well.
 */
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  WORKSPACE_DIR,
  ensureWorkspace,
  resolveReadable,
} from './workspace.js';
import { appendDailyLog } from '../memory/blocks.js';

const execFileAsync = promisify(execFile);

const ALLOWLIST = new Set(['python3', 'node', 'npx', 'npm', 'pip', 'libreoffice', 'ls', 'cat', 'pwd']);
const NPM_SUBCOMMANDS = new Set(['install', 'ci', 'ls', 'list', 'show', 'view', '--version', '--help', '-v']);
const PIP_SUBCOMMANDS = new Set(['install', 'list', 'show', 'check', '--version', '--help', '-V']);

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;
const MAX_OUTPUT_BYTES = 65_536; // per stream

type ShellInput = {
  program: string;
  args: string[];
  timeoutMs?: number;
};

function truncate(text: string): { text: string; truncated: boolean } {
  if (Buffer.byteLength(text, 'utf8') <= MAX_OUTPUT_BYTES) return { text, truncated: false };
  const buf = Buffer.from(text, 'utf8').subarray(0, MAX_OUTPUT_BYTES);
  return { text: buf.toString('utf8') + '\n…[output truncated at 64 KiB]', truncated: true };
}

/** Validate the call against the allowlist + confinement. Returns an error, or the resolved argv to actually run (path args rewritten to absolute paths, so they work from cwd=workspace/). */
async function validateCall(input: ShellInput): Promise<{ error: string | null; resolvedArgs: string[] }> {
  const { program, args } = input;
  const refuse = (detail: string) => ({ error: detail, resolvedArgs: args });
  if (!ALLOWLIST.has(program)) {
    return refuse(`Refused: "${program}" is not on the shell allowlist. Allowed: ${[...ALLOWLIST].sort().join(', ')}. No network tools, no shells, no file-deletion tools.`);
  }
  if (input.timeoutMs !== undefined && (input.timeoutMs < 1_000 || input.timeoutMs > MAX_TIMEOUT_MS)) {
    return refuse(`Refused: timeoutMs must be between 1000 and ${MAX_TIMEOUT_MS}.`);
  }

  // python3 / node: first arg must be a script file inside workspace/ or skills/.
  // Inline code (-c, -e, --eval) and -m module runs are blocked.
  if (program === 'python3' || program === 'node') {
    const script = args[0];
    if (!script) return refuse(`Refused: ${program} needs a script file as its first argument.`);
    if (script.startsWith('-')) {
      return refuse(`Refused: ${program} inline code and module flags (${script}) are blocked — run a script file inside workspace/ or skills/ instead.`);
    }
    const resolved = await resolveReadable(script);
    if (!resolved) return refuse(`Refused: script "${script}" is outside workspace/ and skills/. Scripts live only there.`);
    try {
      const st = await stat(resolved);
      if (!st.isFile()) return refuse(`Refused: "${script}" is not a file.`);
    } catch {
      return refuse(`Refused: script "${script}" does not exist.`);
    }
    return { error: null, resolvedArgs: [resolved, ...args.slice(1)] };
  }

  if (program === 'npm') {
    const sub = args[0];
    if (sub && !NPM_SUBCOMMANDS.has(sub)) {
      return refuse(`Refused: npm subcommand "${sub}" is not allowed. Allowed: install, ci, ls, list, show, view.`);
    }
    return { error: null, resolvedArgs: args };
  }

  if (program === 'pip') {
    const sub = args[0];
    if (sub && !PIP_SUBCOMMANDS.has(sub)) {
      return refuse(`Refused: pip subcommand "${sub}" is not allowed. Allowed: install, list, show, check.`);
    }
    return { error: null, resolvedArgs: args };
  }

  if (program === 'ls' || program === 'cat') {
    const resolvedArgs: string[] = [];
    for (const arg of args) {
      if (arg.startsWith('-')) {
        resolvedArgs.push(arg); // flags on read-only commands are fine
        continue;
      }
      const resolved = await resolveReadable(arg);
      if (!resolved) return refuse(`Refused: path "${arg}" is outside workspace/ and skills/.`);
      resolvedArgs.push(resolved);
    }
    return { error: null, resolvedArgs };
  }

  // npx, libreoffice, pwd: no per-arg path check (npx fetches packages;
  // libreoffice args are files the caller names — cwd confinement + the
  // permit gate are the controls; see the header caveat).
  return { error: null, resolvedArgs: args };
}

export const runShellTool = createTool({
  id: 'run-shell',
  description:
    'Run ONE allowlisted program with arguments — no shell, no pipes, no redirects. Allowed: python3, node (script file inside workspace/ or skills/ only — no -c/-e/-m), npx, npm (install/ci/ls/list/show/view), pip (install/list/show/check), libreoffice, ls, cat, pwd. Paths resolve against workspace/ first, then the project skills/ folder, so "skills/docx/..." reaches the vendored skill scripts. Blocked: curl, wget, ssh, nc, rm, mv, cp, chmod, bash, sh, and everything else. Cwd is always workspace/. EVERY command suspends for human approval (the Tether permit seam) and only runs after approval — use request-tether-permit first. Output capped at 64 KiB per stream. This is NOT a sandbox: a permitted command can read process environment and write inside workspace/ — the approving human is the control.',
  inputSchema: z.object({
    program: z.string().describe('Program to run, e.g. "python3", "node", "libreoffice", "ls". Must be on the allowlist.'),
    args: z.array(z.string()).default([]).describe('Arguments. For python3/node the first arg must be a script file inside workspace/ or skills/.'),
    timeoutMs: z.number().int().optional().describe('Timeout in ms, 1000–120000. Default 30000.'),
  }),
  outputSchema: z.object({
    status: z.string(),
    program: z.string().optional(),
    exitCode: z.number().nullable().optional(),
    stdout: z.string().optional(),
    stderr: z.string().optional(),
    detail: z.string().optional(),
  }),
  // Every command suspends for human approval (the permit seam).
  requireApproval: true,
  // Reject invalid calls before the human ever sees them.
  beforeApproval: async input => {
    const { error } = await validateCall(input as ShellInput);
    if (error) {
      return { proceed: false as const, output: { status: 'refused', detail: error } };
    }
    return undefined;
  },
  execute: async input => {
    // Re-validate inside execute: state can change while a call is paused.
    const { error, resolvedArgs } = await validateCall(input as ShellInput);
    if (error) return { status: 'refused', detail: error };
    await ensureWorkspace();
    const timeout = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let result: { stdout: string; stderr: string };
    let exitCode: number | null = null;
    try {
      result = await execFileAsync(input.program, resolvedArgs, {
        cwd: WORKSPACE_DIR,
        timeout,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
      });
      exitCode = 0;
    } catch (err) {
      const e = err as { code?: number | string; stdout?: string; stderr?: string; killed?: boolean; message?: string };
      if (e.killed) {
        return {
          status: 'timeout',
          program: input.program,
          exitCode: null,
          detail: `Command timed out after ${timeout}ms and was killed: ${input.program} ${resolvedArgs.join(' ')}`,
        };
      }
      result = { stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
      exitCode = typeof e.code === 'number' ? e.code : null;
      // execFile errors without stdout/stderr (e.g. spawn failure) surface here.
      if (result.stdout === '' && result.stderr === '') {
        return {
          status: 'failed',
          program: input.program,
          exitCode,
          detail: `Command failed to run: ${e.message ?? String(err)}`,
        };
      }
    }
    const out = truncate(result.stdout);
    const errOut = truncate(result.stderr);
    await appendDailyLog(
      `Shell command run: ${input.program} ${resolvedArgs.join(' ')} → exit ${exitCode}${out.truncated || errOut.truncated ? ' (output truncated at 64 KiB/stream)' : ''}.`,
    );
    return {
      status: exitCode === 0 ? 'ok' : 'non-zero-exit',
      program: input.program,
      exitCode,
      stdout: out.text,
      stderr: errOut.text,
      detail: out.truncated || errOut.truncated ? 'Output truncated at 64 KiB per stream.' : undefined,
    };
  },
});
