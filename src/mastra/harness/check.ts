/**
 * Kumwai — harness: expected-vs-saw check feedback.
 *
 * Loop layer (Nov 24, 2026). "Red" is a verdict, and it tells the
 * agent almost nothing. Real feedback says what was expected, what
 * actually happened, and what changed:
 *
 *   FAILED <check>
 *   EXPECTED <what green looks like>
 *   SAW <what actually happened>
 *   DIFF <what differs, when it helps>
 *   NEXT <the direction to try>
 *
 * EXPECTED vs SAW turns a red light into a direction. Every check in
 * Kumwai that can fail — a URL that should be live, a dossier field
 * that should be verified, a step that should have produced output —
 * reports in this shape, never as a bare "failed".
 */
export interface CheckResult {
  /** What was checked, in plain words. */
  check: string;
  passed: boolean;
  /** What green looks like. */
  expected: string;
  /** What actually happened. */
  saw: string;
  /** What differs, when naming it helps. */
  diff?: string;
  /** The direction to try next. */
  next: string;
}

export function passCheck(check: string, expected: string, saw: string): CheckResult {
  return { check, passed: true, expected, saw, next: 'Continue.' };
}

export function failCheck(
  check: string,
  expected: string,
  saw: string,
  next: string,
  diff?: string,
): CheckResult {
  return { check, passed: false, expected, saw, next, diff };
}

export function formatCheckFeedback(result: CheckResult): string {
  const lines = [
    `${result.passed ? 'PASS' : 'FAILED'} ${result.check}`,
    `EXPECTED ${result.expected}`,
    `SAW ${result.saw}`,
  ];
  if (result.diff) lines.push(`DIFF ${result.diff}`);
  lines.push(`NEXT ${result.next}`);
  return lines.join('\n');
}
