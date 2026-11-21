/**
 * Kumwai — load-skill tool.
 *
 * How Kumwai discovers and loads Agent Skills at runtime:
 * - Call with NO name to list the skills she has (name + when to use each).
 * - Call with a name to load that skill whole: its SKILL.md instructions
 *   plus the inventory of its vendored helper scripts.
 *
 * The loaded text includes a KUMWAI ADAPTATION header. Honour it: the
 * knowledge in a skill (formats, gotchas, QA checklists) is live and
 * usable for planning and drafting. The execution steps in a skill —
 * running scripts, shell commands, installs, renders — run through the
 * workspace-file and run-shell tools, each behind a Tether permit
 * (human approval). Never claim a script ran or a file was produced
 * before the tool reports it.
 */
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { listSkills, loadSkill } from '../skills/loader.js';

export const loadSkillTool = createTool({
  id: 'load-skill',
  description:
    'Discover and load Kumwai\'s skills. Call with no name to list the available skills (name + when to use each); call with a name to load that skill\'s full instructions. ALWAYS load the matching skill before doing document work: docx for Word documents, pdf for PDFs, pptx for slide decks, xlsx for spreadsheets. The loaded skill tells you the formats, gotchas, and QA steps — follow them when planning and drafting. Execution runs through the workspace-file and run-shell tools, both permit-gated: get a permit first, then run the skill\'s scripts. Never claim a script ran or a file was created before the tool reports it.',
  inputSchema: z.object({
    name: z
      .string()
      .optional()
      .describe('Skill to load, e.g. "docx", "pdf", "pptx", "xlsx". Omit to list all available skills.'),
  }),
  outputSchema: z.object({
    status: z.string(),
    skills: z
      .array(z.object({ name: z.string(), description: z.string() }))
      .optional(),
    name: z.string().optional(),
    description: z.string().optional(),
    content: z.string().optional(),
    scripts: z.array(z.string()).optional(),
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
    return {
      status: 'loaded',
      name: skill.name,
      description: skill.description,
      content: skill.content,
      scripts: skill.scripts,
    };
  },
});
