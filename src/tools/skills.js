/**
 * Kumwai — load-skill tool (plain Node rebuild, Nov 24, 2026).
 *
 * Reads a skill from skills/ — pure file reading, no model calls, no
 * execution, no permit needed (internal work, like reading memory).
 */
import { listSkills, loadSkill } from '../skills/loader.js';

export const loadSkillTool = {
  name: 'load-skill',
  description:
    'Load one Agent Skill from the skills/ folder by name — "docx", "pdf", "pptx", or "xlsx" for the document skills. Returns the skill instructions (formats, gotchas, QA checklists) and the list of vendored helper scripts. Before any document work, call this with exactly one of those four words. Pure file reading: no permit needed.',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Skill name, e.g. "docx", "pdf", "pptx", "xlsx".' },
    },
    required: ['name'],
  },
  async execute(input) {
    const skill = await loadSkill(input.name);
    if (!skill) {
      const known = await listSkills();
      return {
        status: 'not-found',
        detail: `No skill named "${input.name}". Known skills: ${known.map(s => s.name).join(', ') || '(none)'}.`,
      };
    }
    return {
      status: 'ok',
      name: skill.name,
      description: skill.description,
      content: skill.content,
      scripts: skill.scripts,
    };
  },
};
