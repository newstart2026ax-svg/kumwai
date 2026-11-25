/**
 * Kumwai — workspace confinement for the execution tools.
 *
 * Every file Kumwai reads or writes, and every shell command she runs,
 * lives inside `workspace/` at the project root. That folder is her
 * desk: documents she produces, scripts she writes, files she is asked
 * to work on. Nothing outside it is touchable — except the vendored
 * skill scripts under `skills/`, which are read-only sources she may
 * execute (they are how the document skills do their work).
 *
 * Safety is layered, and the layers are NOT equal:
 *  1. The permit gate (permit.js) is the enforcement: writes and shell
 *     commands suspend the run until a human approves.
 *  2. Path containment (this file) is defense-in-depth: even an approved
 *     call cannot escape the workspace / skills directories.
 *  3. The shell allowlist (shell.js) narrows what can be asked for.
 * What is NOT true: the shell is not a sandbox. A permitted script can
 * read process env and can write inside the workspace. The human
 * approving a command is the control — review what it does first.
 */
import { mkdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SKILLS_DIR } from '../skills/loader.js';

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// Tests override the workspace with KUMWAI_WORKSPACE_DIR so run state
// never lands in the real workspace. Production never sets it.
export const WORKSPACE_DIR = process.env.KUMWAI_WORKSPACE_DIR
  ? path.resolve(process.env.KUMWAI_WORKSPACE_DIR)
  : path.join(PROJECT_ROOT, 'workspace');
export const MAX_FILE_BYTES = 1024 * 1024; // 1 MiB per read/write

export function isPathInside(dir, target) {
  const resolvedDir = path.resolve(dir);
  const resolvedTarget = path.resolve(target);
  return resolvedTarget === resolvedDir || resolvedTarget.startsWith(resolvedDir + path.sep);
}

/**
 * Resolve a user-supplied path inside the workspace. Returns the absolute
 * path, or null when it escapes (absolute paths outside, `..` tricks).
 */
export function resolveInWorkspace(userPath) {
  const resolved = path.resolve(WORKSPACE_DIR, userPath);
  if (!isPathInside(WORKSPACE_DIR, resolved)) return null;
  return resolved;
}

/**
 * Resolve a path a shell command may read or execute: inside the
 * workspace, or inside the vendored skills directory (read-only source).
 * Paths are written as the agent sees them — "notes/x.md" (workspace) or
 * "skills/docx/..." (project-root skills folder). Both candidates are
 * computed; when both land inside their roots, the one that actually
 * exists wins (so "skills/docx" reaches the real skills folder, not a
 * nonexistent workspace/skills). When neither exists, the workspace
 * candidate is returned so the caller can report "does not exist".
 * Returns null only when the path is outside both roots.
 */
export async function resolveReadable(userPath) {
  const inWorkspace = path.resolve(WORKSPACE_DIR, userPath);
  const fromRoot = path.resolve(PROJECT_ROOT, userPath);
  const wsOk = isPathInside(WORKSPACE_DIR, inWorkspace);
  const skillsOk = isPathInside(path.resolve(SKILLS_DIR), fromRoot);
  if (!wsOk && !skillsOk) return null;
  for (const candidate of [inWorkspace, fromRoot]) {
    const allowed =
      (candidate === inWorkspace && wsOk) || (candidate === fromRoot && skillsOk);
    if (!allowed) continue;
    try {
      await stat(candidate);
      return candidate;
    } catch {
      // Not here — try the other root.
    }
  }
  return wsOk ? inWorkspace : fromRoot;
}

/**
 * Symlink check: for a path that already exists, confirm its real location
 * is still inside the allowed root. Returns false when it escapes (or the
 * check itself fails on an existing path — fail closed).
 */
export async function realPathIsInside(absPath, root) {
  try {
    const real = await realpath(absPath);
    return isPathInside(root, real);
  } catch {
    return false;
  }
}

export async function ensureWorkspace() {
  await mkdir(WORKSPACE_DIR, { recursive: true });
}
