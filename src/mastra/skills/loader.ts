/**
 * Kumwai — skill loader.
 *
 * Agent Skills live in `skills/` at the project root: one folder per skill,
 * each with a `SKILL.md` (YAML frontmatter `name` + `description`, then the
 * instructions) and, for the document skills, vendored helper `scripts/`.
 *
 * This loader is pure file reading — no model calls, no execution. It is
 * how the `load-skill` tool discovers and loads skills at runtime. Adding
 * a skill later means dropping a folder under `skills/`; nothing here
 * hardcodes the list.
 *
 * Safety: skill names are validated against a strict pattern and resolved
 * inside the skills directory, so a crafted name can never escape it.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SKILLS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'skills');

export interface SkillSummary {
  name: string;
  description: string;
  path: string;
}

export interface Skill extends SkillSummary {
  content: string;
  scripts: string[];
}

const NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

/** Parse the `---` frontmatter block at the top of a SKILL.md. Returns null when absent. */
export function parseFrontmatter(text: string): { name: string; description: string } | null {
  if (!text.startsWith('---\n')) return null;
  const end = text.indexOf('\n---\n', 4);
  if (end === -1) return null;
  const block = text.slice(4, end);
  const fields: Record<string, string> = {};
  for (const line of block.split('\n')) {
    const m = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (m) fields[m[1]] = m[2].trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
  }
  if (!fields.name || !fields.description) return null;
  return { name: fields.name, description: fields.description };
}

/** List every skill folder under skills/ that has a readable SKILL.md. */
export async function listSkills(): Promise<SkillSummary[]> {
  let entries;
  try {
    entries = await readdir(SKILLS_DIR, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: SkillSummary[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const skillPath = path.join(SKILLS_DIR, entry.name);
    let text: string;
    try {
      text = await readFile(path.join(skillPath, 'SKILL.md'), 'utf8');
    } catch {
      continue;
    }
    const fm = parseFrontmatter(text);
    if (!fm) continue;
    out.push({ name: fm.name, description: fm.description, path: skillPath });
  }
  return out;
}

/** Recursively list files under a directory, relative to it. */
async function listFilesRecursive(dir: string, base: string): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await listFilesRecursive(full, base)));
    } else {
      out.push(path.relative(base, full));
    }
  }
  return out;
}

/**
 * Load one skill whole: frontmatter, full SKILL.md content, and the
 * inventory of vendored helper scripts (stored, NOT executed).
 * Returns null when the name is invalid or the skill does not exist.
 */
export async function loadSkill(name: string): Promise<Skill | null> {
  if (!NAME_PATTERN.test(name)) return null;
  const skillPath = path.join(SKILLS_DIR, name);
  // The name is pattern-validated, so this join cannot escape SKILLS_DIR.
  const resolved = path.resolve(skillPath);
  if (!resolved.startsWith(path.resolve(SKILLS_DIR) + path.sep)) return null;
  let text: string;
  try {
    text = await readFile(path.join(resolved, 'SKILL.md'), 'utf8');
  } catch {
    return null;
  }
  const fm = parseFrontmatter(text);
  if (!fm || fm.name !== name) return null;
  const scriptsDir = path.join(resolved, 'scripts');
  let scripts: string[] = [];
  try {
    const st = await stat(scriptsDir);
    if (st.isDirectory()) scripts = await listFilesRecursive(scriptsDir, resolved);
  } catch {
    scripts = [];
  }
  return { name: fm.name, description: fm.description, path: resolved, content: text, scripts };
}
