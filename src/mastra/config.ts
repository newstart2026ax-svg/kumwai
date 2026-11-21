/**
 * Kumwai — configuration.
 *
 * Everything secret comes from the environment. Nothing is committed here.
 * Seth supplies the Groq (or Together) API key later through secure entry;
 * until then the build boots, the agent loads, and live model calls report
 * the missing key instead of failing obscurely.
 */
import { z } from 'zod';

const envSchema = z.object({
  /** Groq API key — the model provider. Supplied by Seth, later. */
  GROQ_API_KEY: z.string().min(1).optional(),
  /** Llama model id on Groq. Qwen 3.8 27B is the live model (Nov 21, 2026):
   * Groq does not serve Llama 4 Scout to this account (404), so Scout —
   * the intended model — is swapped out until that changes. */
  GROQ_MODEL: z.string().default('qwen/qwen3.8-27b'),
  /** Together AI key — alternative Llama route, not wired yet. */
  TOGETHER_API_KEY: z.string().min(1).optional(),
  /** Where Kumwai's block memory lives on disk. */
  KUMWAI_MEMORY_DIR: z.string().default('./memory'),
  /** The one user Kumwai is built for. */
  KUMWAI_USER_ID: z.string().default('seth'),
  /** Mem0 telemetry. OFF, always — set here so it can never phone home. */
  MEM0_TELEMETRY: z.string().default('false'),
});

export const env = envSchema.parse(process.env);

// Enforce Mem0 telemetry off at runtime, even if the env file is edited.
process.env.MEM0_TELEMETRY = 'false';

export const hasModelKey = Boolean(env.GROQ_API_KEY);
export const modelId = env.GROQ_MODEL;
