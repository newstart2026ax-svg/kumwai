/**
 * Kumwai — start-background-run tool (plain Node rebuild, Nov 24, 2026).
 *
 * The handle the agent holds on background work. When a task will take
 * a while — research, a prospecting pass, anything needing web searches
 * + verification — the agent does NOT do it inside the chat turn (the
 * reply would die at the ~100s tunnel cutoff). She starts a workflow
 * run here, which returns the run id immediately while the run
 * continues in the background, and she replies short, ending with a
 * line `RUN: <workflowId>:<runId>` so the chat page can poll that run
 * and post the answer in blocks when it lands.
 *
 * Internal work: starting a research-only run needs no permit — it
 * only reads the web and writes the run's own files (PROGRESS.md,
 * trace, result.md), the same as the prospecting workflow already
 * does. A run that needed a permit would suspend for human approval
 * like a foreground one does; these two workflows cannot, by
 * construction — neither calls the permit tool, the file tool, or the
 * shell. The gate is not bypassed by going background.
 */
import { startResearchRun } from '../workflows/research.js';
import { startProspectingRun } from '../workflows/prospecting.js';

export const startBackgroundRunTool = {
  name: 'start-background-run',
  description:
    'Start a long job in the background and return immediately with its run id — never block the chat on research. Use kind "research" for one question answered from live sources, or kind "prospecting" for one prospecting pass (breach watch + prospect hunt for a vertical). The run works on its own; reply short, name the run id, and end your reply with a line RUN: <workflowId>:<runId> so the chat page can poll it and post the answer in blocks. Research and prospecting runs are read-only work (web + their own run files) and need no permit.',
  parameters: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: ['research', 'prospecting'], description: 'Which background job: one research question, or one prospecting pass.' },
      question: { type: 'string', description: 'Research only: the question to answer from live sources.' },
      vertical: { type: 'string', description: 'Prospecting only: regulated vertical — healthcare, banking, legal, or defense.' },
      huntQuery: { type: 'string', description: 'Prospecting only: prospect-hunt focus.' },
      breachQuery: { type: 'string', description: 'Prospecting only: breach-watch focus.' },
    },
    required: ['kind'],
  },
  async execute(input, ctx = {}) {
    try {
      if (input.kind === 'research') {
        if (!input.question?.trim()) {
          return {
            runId: '',
            workflowId: 'research-workflow',
            status: 'failed',
            detail: 'Research needs a question — none was given, so no run was started.',
          };
        }
        const { runId } = await startResearchRun({ question: input.question.trim() }, { fetchImpl: ctx.fetchImpl });
        return {
          runId,
          workflowId: 'research-workflow',
          status: 'started',
          detail: `Research run ${runId} started in the background. The answer lands in workspace/runs/${runId}/result.md and as the run output, in short blocks.`,
        };
      }
      if (!input.vertical?.trim()) {
        return {
          runId: '',
          workflowId: 'prospecting-workflow',
          status: 'failed',
          detail: 'Prospecting needs a vertical (healthcare, banking, legal, or defense) — none was given, so no run was started.',
        };
      }
      const { runId } = await startProspectingRun(
        {
          vertical: input.vertical.trim(),
          ...(input.huntQuery ? { huntQuery: input.huntQuery } : {}),
          ...(input.breachQuery ? { breachQuery: input.breachQuery } : {}),
        },
        { fetchImpl: ctx.fetchImpl },
      );
      return {
        runId,
        workflowId: 'prospecting-workflow',
        status: 'started',
        detail: `Prospecting run ${runId} started in the background for ${input.vertical.trim()}. The brief lands in workspace/prospecting/ and the blocks in workspace/runs/${runId}/result.md.`,
      };
    } catch (err) {
      const workflowId = input.kind === 'prospecting' ? 'prospecting-workflow' : 'research-workflow';
      return {
        runId: '',
        workflowId,
        status: 'failed',
        detail: `Could not start the run: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  },
};
