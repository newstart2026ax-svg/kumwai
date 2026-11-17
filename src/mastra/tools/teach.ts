/**
 * Kumwai — teach-other-agents hook (STUB, future capability).
 *
 * Seth's design: in the FUTURE (not now) Kumwai should be able to teach
 * other agents. What teaching means here: a lesson is a memory block —
 * something Kumwai learned, written down plainly enough that another
 * agent can read it and use it. Teaching is exporting a lesson block to a
 * target agent, through the permit gate like any other outside action.
 *
 * This file is the HOOK, not the capability:
 * - The tool interface is defined and documented.
 * - The tool refuses to transfer anything today and says so plainly.
 * - The shape it will take is recorded here so the later build has a
 *   seam to fill, not a blank page.
 *
 * Deliberately NOT built now: no lesson export, no agent-to-agent
 * transfer, no shared memory writes. Seth's word for the future step.
 */
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

export const teachAgentTool = createTool({
  id: 'teach-agent',
  description:
    'STUB — teach another agent a lesson Kumwai has learned. NOT YET IMPLEMENTED by Seth\'s decision: the capability is future work. The interface is defined so the later build has a seam: a lesson is a memory block, teaching is exporting that block to a target agent through the permit gate. Calling this tool today returns not-implemented and records nothing.',
  inputSchema: z.object({
    targetAgent: z.string().describe('The agent to teach, by name or id.'),
    topic: z.string().describe('What the lesson is about.'),
    lessonBlock: z.string().describe('Path of the memory block holding the lesson, e.g. "memory/lessons/x.md".'),
  }),
  outputSchema: z.object({
    status: z.string(),
    detail: z.string(),
  }),
  execute: async input => {
    return {
      status: 'not-implemented',
      detail:
        `Teaching is future work (Seth's decision, Nov 12, 2026). ` +
        `No lesson was transferred to ${input.targetAgent} on "${input.topic}". ` +
        `When it is built: the lesson block at ${input.lessonBlock} will be exported through a Tether permit, and the transfer will be logged in the daily log.`,
    };
  },
});
