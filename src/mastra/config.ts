/**
 * Kumwai — configuration.
 *
 * Everything secret comes from the environment. Nothing is committed here.
 * Seth supplies keys through secure entry; until then the build boots, the
 * agent loads, and live model calls report the missing key instead of
 * failing obscurely.
 */
import { z } from 'zod';

const envSchema = z.object({
  /** OpenRouter API key — the live model provider (Nov 22, 2026).
   * Paid credits bought with Seth's Cash App card; Groq's free tier
   * capped him at about one message a minute. */
  OPENROUTER_API_KEY: z.string().min(1).optional(),
  /** Model id on OpenRouter. Qwen3 32B is the live model (Nov 22, 2026) —
   * same Qwen family as the Groq Qwen 3.8 27B it replaces. */
  OPENROUTER_MODEL: z.string().default('qwen/qwen3-32b'),
  /** Groq API key — previous provider, kept as fallback. Groq free tier:
   * 7,000 input tokens/min, 1,000 output/min (measured Nov 22, 2026). */
  GROQ_API_KEY: z.string().min(1).optional(),
  /** Llama model id on Groq. Qwen 3.8 27B was live Nov 21-22, 2026. */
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

export const hasModelKey = Boolean(env.OPENROUTER_API_KEY);
export const modelId = env.OPENROUTER_MODEL;
