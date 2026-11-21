/**
 * Kumwai — load-skill tool.
 *
 * How Kumwai discovers and loads Agent Skills at runtime:
 * - Call load-skill with the skill's name (required): "docx", "pdf",
 *   "pptx", or "xlsx". It loads that skill whole: its SKILL.md
 *   instructions plus the inventory of its vendored helper scripts.
 * - The list of skills lives in the loader (listSkills); the tool no
 *   longer lists — the name is required so the model cannot pass null
 *   and loop (seen live with Qwen, Nov 21, 2026).
 *
 * The loaded text includes a KUMWAI ADAPTATION header. Honour it: the
 * knowledge in a skill (formats, gotchas, QA checklists) is live and
 * usable for planning and drafting. The execution steps in a skill —
 * running scripts, shell commands, installs, renders — run through the
 * workspace-file and run-shell tools, each behind a Tether permit
 * (human approval). Never claim a script ran or a file was produced
 * before the tool reports it.
 *
 * CONTEXT BUDGET (Nov 21, 2026): Groq's free tier allows 7000 input
 * tokens per minute for qwen/qwen3.8-27b, and the agent's base context
 * is already ~3350 tokens. A full skill result is 2500-8400 tokens
 * (pptx alone is ~8400), which blows the next call past the limit and
 * 429s the turn. So the tool result is TRIMMED: skill content capped
 * at 6000 chars and the script list replaced by a count + directory.
 * The full text always lives at skills/<name>/SKILL.md and can be read
 * in sections with the file tool when the agent needs more.
 */
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { listSkills, loadSkill } from '../skills/loader.js';

/** Max skill-content chars returned in a tool result (see header). */
export const SKILL_CONTENT_CHARS = 6000;

export const loadSkillTool = createTool({
  id: 'load-skill',
  description:
    'Load one of Kumwai\'s skills by name. ALWAYS pass the name as a plain string: "docx" for Word documents, "pdf" for PDFs, "pptx" for slide decks, "xlsx" for spreadsheets. The name is REQUIRED — never pass null, never omit it, never pass an empty string. There are exactly four skills: docx, pdf, pptx, xlsx. Load the matching skill before doing document work: the loaded skill tells you the formats, gotchas, and QA steps — follow them when planning and drafting. The returned content is the first 6000 characters; if it says truncated, read the rest from skills/<name>/SKILL.md with the file tool. Scripts are listed by count and directory, not by name — list them with ls when you need one. Execution runs through the workspace-file and run-shell tools, both permit-gated: get a permit first, then run the skill\'s scripts. Never claim a script ran or a file was created before the tool reports it.',
  inputSchema: z.object({
    name: z
      .string()
      .min(1)
      .describe('Skill to load. REQUIRED. Exactly one of: "docx", "pdf", "pptx", "xlsx".'),
  }),
  outputSchema: z.object({
    status: z.string(),
    skills: z
      .array(z.object({ name: z.string(), description: z.string() }))
      .optional(),
    name: z.string().optional(),
    description: z.string().optional(),
    content: z.string().optional(),
    truncated: z.boolean().optional(),
    scriptCount: z.number().optional(),
    scriptsDir: z.string().optional(),
    detail: z.string().optional(),
  }),
  execute: async input => {
    if (!input.name) {
      const skills = await listSkills();
      return {
        status: 'listed',
        skills: skills.map(s => ({ name: s.name, description: s.description })),
      };
    }
    const skill = await loadSkill(input.name);
    if (!skill) {
      const available = (await listSkills()).map(s => s.name);
      return {
        status: 'not-found',
        detail: `No skill named "${input.name}". Available: ${available.join(', ') || '(none)'}.`,
      };
    }
    // Trimmed for the free-tier context budget (see header): content
    // capped, scripts reduced to a count + directory.
    const truncated = skill.content.length > SKILL_CONTENT_CHARS;
    return {
      status: 'loaded',
      name: skill.name,
      description: skill.description,
      content: truncated
        ? skill.content.slice(0, SKILL_CONTENT_CHARS) +
          `\n\n[... truncated at ${SKILL_CONTENT_CHARS} chars — full text at skills/${skill.name}/SKILL.md; read it in sections with the file tool if you need more.]`
        : skill.content,
      truncated,
      scriptCount: skill.scripts.length,
      scriptsDir: `skills/${skill.name}/scripts`,
    };
  },
});
