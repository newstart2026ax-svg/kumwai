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
  /** Groq API key — the Llama provider. Supplied by Seth, later. */
  GROQ_API_KEY: z.string().min(1).optional(),
  /** Llama model id on Groq. Scout is the default; Seth can pick another. */
  GROQ_MODEL: z.string().default('meta-llama/llama-4-scout-17b-16e-instruct'),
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
