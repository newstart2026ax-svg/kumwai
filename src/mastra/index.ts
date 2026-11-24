/**
 * Kumwai — Mastra instance.
 *
 * Local only. Nothing here deploys, publishes, or spends money.
 * The agent loads and the memory tools work without any API key;
 * live Llama calls need GROQ_API_KEY from the environment.
 */
import { Mastra } from '@mastra/core/mastra';
import { kumwaiAgent, kumwaiStore } from './agents/kumwai.js';
import { outsideActionWorkflow } from './workflows/outside-action.js';
import { learnFromChatsWorkflow } from './workflows/learn-from-chats.js';
import { prospectingWorkflow } from './workflows/prospecting.js';
import { researchWorkflow } from './workflows/research.js';

export const mastra = new Mastra({
  agents: { kumwai: kumwaiAgent },
  workflows: { outsideActionWorkflow, learnFromChatsWorkflow, prospectingWorkflow, researchWorkflow },
  storage: kumwaiStore,
});
