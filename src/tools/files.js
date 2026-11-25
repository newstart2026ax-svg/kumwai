/**
 * Kumwai — file tool (workspace-file).
 *
 * Ported from the Mastra build's tools/files.ts, behaviour unchanged.
 *
 * Read a text file, write/create a file, list a directory — all confined
 * to `workspace/` at the project root. Text only, 1 MiB per read/write.
 * No reading or writing outside the workspace, ever: absolute paths,
 * `..` escapes, and symlinks pointing out are refused.
 *
 * PERMIT GATING — what is enforced, and what is still a stub:
 *  - ENFORCED: every WRITE suspends the run for human approval, via
 *    requirePermit (permit.js). The run cannot execute the write until a
 *    human approves it; a decline stops it. That suspension IS the Tether
 *    permit seam in this build — the same seam as request-tether-permit.
 *  - NOT permit-gated (by design): reads and directory listings are
 *    internal work, like reading memory. They need no permit and run
 *    without suspending.
 *  - STUBBED: the approval is a human tap, not a live Tether permit
 *    from gate.shaethonai.com. Live gate wiring is a later, separately
 *    authorized step. Do not claim otherwise.
 *
 * The agent instructions require Kumwai to use request-tether-permit
 * before any write as well — belt and suspenders, both real.
 */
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
import { requirePermit } from './permit.js';

/** Shared validation: path containment + (for existing paths) symlink check. Returns an error string or null. */
async function validatePath(input) {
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

export const workspaceFileTool = {
  name: 'workspace-file',
  description:
    'Read, write, or list files inside Kumwai\'s workspace/ folder only. Ops: read (text file, max 1 MiB), write (create/overwrite a text file, max 1 MiB), list (one directory). Paths are relative to workspace/ and can never escape it — absolute paths, "..", and symlinks pointing out are refused. READS and LISTINGS are internal work and need no permit. WRITES are outside-world state changes: they suspend for human approval (the Tether permit seam) and only run after approval. Before any write, also use the request-tether-permit tool. Never claim a file was written before the tool reports it.',
  parameters: {
    type: 'object',
    properties: {
      op: { type: 'string', enum: ['read', 'write', 'list'], description: 'read: return a text file. write: create/overwrite a text file (permit-gated). list: list one directory.' },
      path: { type: 'string', description: 'Path relative to workspace/, e.g. "notes/draft.md" or "report.docx". Never an absolute path.' },
      content: { type: 'string', description: 'Text to write (write op only). Max 1 MiB.' },
    },
    required: ['op', 'path'],
  },
  async execute(input, ctx = {}) {
    // Re-validate inside execute: state can change while a call is paused.
    const problem = await validatePath(input);
    if (problem) return { status: 'refused', detail: problem };
    const resolved = resolveInWorkspace(input.path);
    await ensureWorkspace();

    if (input.op === 'read') {
      let data;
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
      const out = [];
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name)).slice(0, 200)) {
        const full = path.join(resolved, entry.name);
        let size;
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

    // write — only reached after human approval (requirePermit below).
    if (input.content === undefined) return { status: 'refused', detail: 'Write needs content.' };
    const permit = await requirePermit(ctx, {
      action: `write file workspace/${input.path}`,
      target: `workspace/${input.path}`,
      reason: 'The agent asked to write a file in its workspace.',
      scope: `One write to workspace/${input.path}, nothing more.`,
    });
    if (permit !== 'approved') {
      return { status: 'declined', path: input.path, detail: 'The permit was declined. Nothing was written.' };
    }
    await mkdir(path.dirname(resolved), { recursive: true });
    await writeFile(resolved, input.content, 'utf8');
    await appendDailyLog(`File written: workspace/${input.path} (${Buffer.byteLength(input.content, 'utf8')} bytes).`);
    return { status: 'written', path: input.path, detail: `Wrote ${Buffer.byteLength(input.content, 'utf8')} bytes to workspace/${input.path}.` };
  },
};
