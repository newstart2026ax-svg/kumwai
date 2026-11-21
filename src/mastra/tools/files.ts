/**
 * Kumwai — file tool (workspace-file).
 *
 * Read a text file, write/create a file, list a directory — all confined
 * to `workspace/` at the project root (see workspace.ts). Text only, 1 MiB
 * per read/write. No reading or writing outside the workspace, ever:
 * absolute paths, `..` escapes, and symlinks pointing out are refused.
 *
 * PERMIT GATING — what is enforced, and what is still a stub:
 *  - ENFORCED: every WRITE suspends the run for human approval, via
 *    Mastra `requireApproval` evaluated per call (`op === 'write'`).
 *    The run cannot execute the write until a human approves it; a
 *    decline stops it. That suspension IS the Tether permit seam in
 *    this scaffold — the same seam as request-tether-permit.
 *  - NOT permit-gated (by design, per the bound in permit.ts): reads and
 *    directory listings are internal work, like reading memory. They
 *    need no permit and run without suspending.
 *  - STUBBED: the approval is a human tap, not a live Tether permit
 *    from gate.shaethonai.com. There is no permit token checked inside
 *    `execute` — a direct `.execute()` call bypasses the suspension, as
 *    it does for every tool in this scaffold. Live gate wiring (approval
 *    from a real Tether permit instead of a human tap) is a later,
 *    separately authorized step. Do not claim otherwise.
 *
 * The agent instructions require Kumwai to use request-tether-permit
 * before any write as well — belt and suspenders, both real.
 */
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  MAX_FILE_BYTES,
  WORKSPACE_DIR,
  ensureWorkspace,
  isPathInside,
  realPathIsInside,
  resolveInWorkspace,
} from './workspace.js';
import { appendDailyLog } from '../memory/blocks.js';

const opSchema = z.enum(['read', 'write', 'list']);

type FileInput = {
  op: 'read' | 'write' | 'list';
  path: string;
  content?: string;
};

/** Shared validation: path containment + (for existing paths) symlink check. Returns an error string or null. */
async function validatePath(input: FileInput): Promise<string | null> {
  if (!input.path || typeof input.path !== 'string') return 'A path is required.';
  const resolved = resolveInWorkspace(input.path);
  if (!resolved) return `Refused: "${input.path}" escapes the workspace. Files live only under workspace/.`;
  if (input.op === 'write' && input.content !== undefined && Buffer.byteLength(input.content, 'utf8') > MAX_FILE_BYTES) {
    return `Refused: content is over the 1 MiB write limit.`;
  }
  // Symlink check on anything that already exists (fail closed).
  try {
    await stat(resolved);
    if (!(await realPathIsInside(resolved, WORKSPACE_DIR))) {
      return `Refused: "${input.path}" resolves outside the workspace (symlink).`;
    }
  } catch {
    // Does not exist yet — the containment check above already covers it.
  }
  return null;
}

export const workspaceFileTool = createTool({
  id: 'workspace-file',
  description:
    'Read, write, or list files inside Kumwai\'s workspace/ folder only. Ops: read (text file, max 1 MiB), write (create/overwrite a text file, max 1 MiB), list (one directory). Paths are relative to workspace/ and can never escape it — absolute paths, "..", and symlinks pointing out are refused. READS and LISTINGS are internal work and need no permit. WRITES are outside-world state changes: they suspend for human approval (the Tether permit seam) and only run after approval. Before any write, also use the request-tether-permit tool. Never claim a file was written before the tool reports it.',
  inputSchema: z.object({
    op: opSchema.describe('read: return a text file. write: create/overwrite a text file (permit-gated). list: list one directory.'),
    path: z.string().describe('Path relative to workspace/, e.g. "notes/draft.md" or "report.docx". Never an absolute path.'),
    content: z.string().optional().describe('Text to write (write op only). Max 1 MiB.'),
  }),
  outputSchema: z.object({
    status: z.string(),
    path: z.string().optional(),
    content: z.string().optional(),
    entries: z
      .array(z.object({ name: z.string(), type: z.string(), size: z.number().optional() }))
      .optional(),
    detail: z.string().optional(),
  }),
  // Writes suspend for human approval (the permit seam). Reads and
  // listings are internal work and run without suspending.
  requireApproval: (input: FileInput) => input.op === 'write',
  // Reject invalid calls before the human ever sees them.
  beforeApproval: async input => {
    const problem = await validatePath(input as FileInput);
    if (problem) {
      return { proceed: false as const, output: { status: 'refused', detail: problem } };
    }
    return undefined;
  },
  execute: async input => {
    // Re-validate inside execute: state can change while a call is paused.
    const problem = await validatePath(input as FileInput);
    if (problem) return { status: 'refused', detail: problem };
    const resolved = resolveInWorkspace(input.path) as string;
    await ensureWorkspace();

    if (input.op === 'read') {
      let data: Buffer;
      try {
        const st = await stat(resolved);
        if (!st.isFile()) return { status: 'refused', detail: `"${input.path}" is not a file.` };
        if (st.size > MAX_FILE_BYTES) return { status: 'refused', detail: `"${input.path}" is over the 1 MiB read limit (${st.size} bytes).` };
        data = await readFile(resolved);
      } catch {
        return { status: 'not-found', detail: `No file at "${input.path}".` };
      }
      if (data.includes(0)) return { status: 'refused', detail: `"${input.path}" is not a text file.` };
      return { status: 'read', path: input.path, content: data.toString('utf8') };
    }

    if (input.op === 'list') {
      let entries;
      try {
        const st = await stat(resolved);
        if (!st.isDirectory()) return { status: 'refused', detail: `"${input.path}" is not a directory.` };
        entries = await readdir(resolved, { withFileTypes: true });
      } catch {
        return { status: 'not-found', detail: `No directory at "${input.path}".` };
      }
      const out: { name: string; type: string; size?: number }[] = [];
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name)).slice(0, 200)) {
        const full = path.join(resolved, entry.name);
        let size: number | undefined;
        try {
          const st = await stat(full);
          if (st.isFile()) size = st.size;
        } catch {
          size = undefined;
        }
        out.push({ name: entry.name, type: entry.isDirectory() ? 'directory' : 'file', size });
      }
      return { status: 'listed', path: input.path, entries: out };
    }

    // write — only reached after human approval (requireApproval above).
    if (input.content === undefined) return { status: 'refused', detail: 'Write needs content.' };
    await mkdir(path.dirname(resolved), { recursive: true });
    await writeFile(resolved, input.content, 'utf8');
    await appendDailyLog(`File written: workspace/${input.path} (${Buffer.byteLength(input.content, 'utf8')} bytes).`);
    return { status: 'written', path: input.path, detail: `Wrote ${Buffer.byteLength(input.content, 'utf8')} bytes to workspace/${input.path}.` };
  },
});
