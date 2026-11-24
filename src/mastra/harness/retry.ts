/**
 * Kumwai — harness: the retry cap.
 *
 * Loop layer (Nov 24, 2026). A loop without exits isn't persistence,
 * it's a cost leak. Every retry in Kumwai goes through this cap:
 *
 *   - at most 3 attempts, then it stops — no open-ended "keep trying"
 *   - the same result twice in a row means the attempt has stopped
 *     learning and started looping: escalate to the human (Seth)
 *     instead of retrying
 *
 * An attempt is a function returning a value; isSuccess says whether
 * that value is a pass. A throw counts as a failed attempt whose key is
 * the error message — the same error twice escalates too. The caller
 * decides what "success" means; this helper only enforces the exits.
 */
export type RetryOutcome<T> =
  | { outcome: 'ok'; result: T; attempts: number }
  | { outcome: 'escalated'; result?: T; attempts: number; reason: string }
  | { outcome: 'failed'; result?: T; attempts: number; reason: string };

export interface RetryOptions<T> {
  /** Hard cap on attempts. Default 3. */
  maxAttempts?: number;
  /**
   * Key for "same result" detection. When two consecutive attempts
   * produce the same key, the loop escalates instead of retrying.
   * Omit it and only the attempt cap applies.
   */
  sameResultKey?: (result: T) => string;
  /** Whether a result counts as a pass. Default: any returned value passes. */
  isSuccess?: (result: T) => boolean;
}

export async function withRetryCap<T>(
  fn: (attempt: number) => Promise<T>,
  opts: RetryOptions<T> = {},
): Promise<RetryOutcome<T>> {
  const maxAttempts = opts.maxAttempts ?? 3;
  const isSuccess = opts.isSuccess ?? (() => true);
  let lastKey: string | undefined;
  let lastResult: T | undefined;
  let lastError: string | undefined;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let result: T;
    try {
      result = await fn(attempt);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const key = `threw:${message}`;
      if (opts.sameResultKey && lastKey === key) {
        return {
          outcome: 'escalated',
          attempts: attempt,
          reason: `Same failure twice in a row (${message}) — stopped retrying, escalating to Seth.`,
        };
      }
      lastKey = key;
      lastError = message;
      if (attempt >= maxAttempts) {
        return {
          outcome: 'failed',
          attempts: attempt,
          reason: `Failed after ${maxAttempts} attempts: ${message}`,
        };
      }
      continue;
    }

    lastResult = result;
    if (isSuccess(result)) {
      return { outcome: 'ok', result, attempts: attempt };
    }
    if (opts.sameResultKey) {
      const key = opts.sameResultKey(result);
      if (lastKey === key) {
        return {
          outcome: 'escalated',
          result,
          attempts: attempt,
          reason: `Same result twice in a row (${key}) — stopped retrying, escalating to Seth.`,
        };
      }
      lastKey = key;
    }
    if (attempt >= maxAttempts) {
      return {
        outcome: 'failed',
        result,
        attempts: attempt,
        reason: `No passing result after ${maxAttempts} attempts${lastError ? ` (last error: ${lastError})` : ''}.`,
      };
    }
  }
  // Unreachable: the loop always returns on the last attempt.
  return { outcome: 'failed', attempts: maxAttempts, reason: 'Retry loop ended without a result.' };
}
