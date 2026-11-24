/**
 * Kumwai — start-background-run tool.
 *
 * The handle the agent holds on background work. When a task will take
 * a while — research, a prospecting pass, anything needing web searches
 * + verification — the agent does NOT do it inside the chat turn (the
 * reply would die at the ~100s tunnel cutoff). She starts a workflow
 * run here with start-async, which returns the run id immediately
 * while the run continues in the background, and she replies short,
 * ending with a line `RUN: <workflowId>:<runId>` so the chat page can
 * poll that run and post the answer in blocks when it lands.
 *
 * Internal work: starting a research-only run needs no permit — it
 * only reads the web and writes the run's own files (PROGRESS.md,
 * trace, result.md), the same as the prospecting workflow already
 * does. A run that needed a permit would suspend for human approval
 * like a foreground one does; these two workflows cannot, by
 * construction — neither calls the permit tool, the file tool, or the
 * shell. The gate is not bypassed by going background.
 *
 * The tool needs the Mastra instance from the execution context (the
 * agent runtime provides it). Called directly without one, it fails
 * cleanly and points at the HTTP seam instead (POST
 * /api/workflows/<workflowId>/start-async).
 */
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

/**
 * The tool's execution context types mastra loosely (MastraUnion), so
 * getWorkflow returns AnyWorkflow, which does not type createRun.
 * The runtime has it (Workflow.createRun -> Run.startAsync). A
 * structural cast — not `any` — keeps the call typed and honest.
 */
interface StartAsyncRun {
  startAsync: (args: { inputData: Record<string, unknown> }) => Promise<{ runId: string }>;
}
interface StartAsyncWorkflow {
  createRun: (opts?: { runId?: string }) => Promise<StartAsyncRun>;
}

export const startBackgroundRunTool = createTool({
  id: 'start-background-run',
  description:
    'Start a long job in the background and return immediately with its run id — never block the chat on research. Use kind "research" for one question answered from live sources, or kind "prospecting" for one prospecting pass (breach watch + prospect hunt for a vertical). The run works on its own; reply short, name the run id, and end your reply with a line RUN: <workflowId>:<runId> so the chat page can poll it and post the answer in blocks. Research and prospecting runs are read-only work (web + their own run files) and need no permit.',
  inputSchema: z.object({
    kind: z
      .enum(['research', 'prospecting'])
      .describe('Which background job: one research question, or one prospecting pass.'),
    question: z
      .string()
      .optional()
      .describe('Research only: the question to answer from live sources.'),
    vertical: z
      .string()
      .optional()
      .describe('Prospecting only: regulated vertical — healthcare, banking, legal, or defense.'),
    huntQuery: z.string().optional().describe('Prospecting only: prospect-hunt focus.'),
    breachQuery: z.string().optional().describe('Prospecting only: breach-watch focus.'),
  }),
  outputSchema: z.object({
    runId: z.string(),
    workflowId: z.string(),
    status: z.enum(['started', 'failed']),
    detail: z.string(),
  }),
  execute: async (input, context) => {
    const mastra = context?.mastra;
    if (!mastra) {
      const workflowId = input.kind === 'prospecting' ? 'prospecting-workflow' : 'research-workflow';
      return {
        runId: '',
        workflowId,
        status: 'failed' as const,
        detail:
          `No Mastra instance in the tool context — the run was not started. ` +
          `Start it over HTTP instead: POST /api/workflows/${workflowId}/start-async.`,
      };
    }
    try {
      if (input.kind === 'research') {
        if (!input.question?.trim()) {
          return {
            runId: '',
            workflowId: 'research-workflow',
            status: 'failed' as const,
            detail: 'Research needs a question — none was given, so no run was started.',
          };
        }
        const workflow = mastra.getWorkflow('researchWorkflow') as unknown as StartAsyncWorkflow;
        const run = await workflow.createRun();
        const { runId } = await run.startAsync({
          inputData: { question: input.question.trim() },
        });
        return {
          runId,
          workflowId: 'research-workflow',
          status: 'started' as const,
          detail: `Research run ${runId} started in the background. The answer lands in workspace/runs/${runId}/result.md and as the run output, in short blocks.`,
        };
      }
      if (!input.vertical?.trim()) {
        return {
          runId: '',
          workflowId: 'prospecting-workflow',
          status: 'failed' as const,
          detail: 'Prospecting needs a vertical (healthcare, banking, legal, or defense) — none was given, so no run was started.',
        };
      }
      const workflow = mastra.getWorkflow('prospectingWorkflow') as unknown as StartAsyncWorkflow;
      const run = await workflow.createRun();
      const { runId } = await run.startAsync({
        inputData: {
          vertical: input.vertical.trim(),
          ...(input.huntQuery ? { huntQuery: input.huntQuery } : {}),
          ...(input.breachQuery ? { breachQuery: input.breachQuery } : {}),
        },
      });
      return {
        runId,
        workflowId: 'prospecting-workflow',
        status: 'started' as const,
        detail: `Prospecting run ${runId} started in the background for ${input.vertical.trim()}. The brief lands in workspace/prospecting/ and the blocks in workspace/runs/${runId}/result.md.`,
      };
    } catch (err) {
      const workflowId = input.kind === 'prospecting' ? 'prospecting-workflow' : 'research-workflow';
      return {
        runId: '',
        workflowId,
        status: 'failed' as const,
        detail: `Could not start the run: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  },
});
