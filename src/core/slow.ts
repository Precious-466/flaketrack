import type { RunRecord } from "../record";

/** Fewer earlier runs than this and there is no reliable "usual" duration. */
export const MIN_RUNS_FOR_BASELINE = 5;

/** Ignore smaller slowdowns: 2 ms -> 10 ms is 5x slower, but it is only noise. */
export const MIN_SLOWDOWN_MS = 500;

export interface SlowTest {
  id: string;
  /** Median duration over earlier passing runs. */
  usualMs: number;
  /** Duration in the current run. */
  currentMs: number;
}

/**
 * Tests that passed in the current run but took at least `factor` times their
 * usual duration, biggest slowdown first. A factor of 0 or less turns this off.
 *
 * Only passing results count, because a failing test may stop early or wait for
 * a timeout. Only runs of the same workflow are compared, because another
 * workflow may use a different machine. `history` may include the current run.
 */
export function findSlowTests(
  current: RunRecord,
  history: RunRecord[],
  factor: number,
): SlowTest[] {
  if (factor <= 0) return [];

  const earlier = new Map<string, number[]>(); // test id -> one duration per run
  for (const run of history) {
    const isCurrent =
      run.runId === current.runId && run.attempt === current.attempt;
    if (isCurrent || run.workflow !== current.workflow) continue;
    for (const [id, ms] of passingDurations(run)) {
      const durations = earlier.get(id);
      if (durations) durations.push(ms);
      else earlier.set(id, [ms]);
    }
  }

  const slow: SlowTest[] = [];
  for (const [id, currentMs] of passingDurations(current)) {
    const durations = earlier.get(id) ?? [];
    if (durations.length < MIN_RUNS_FOR_BASELINE) continue;
    const usualMs = median(durations);
    if (currentMs - usualMs < MIN_SLOWDOWN_MS) continue;
    if (currentMs >= usualMs * factor) slow.push({ id, usualMs, currentMs });
  }
  return slow.sort(
    (a, b) =>
      b.currentMs - b.usualMs - (a.currentMs - a.usualMs) ||
      a.id.localeCompare(b.id),
  );
}

/** Duration per passing test. If an ID appears more than once, the slowest one counts. */
function passingDurations(run: RunRecord): Map<string, number> {
  const durations = new Map<string, number>();
  for (const t of run.tests) {
    if (t.status !== "passed") continue;
    durations.set(t.id, Math.max(durations.get(t.id) ?? 0, t.durationMs));
  }
  return durations;
}

/** The median, unlike the average, is not thrown off by one unusually slow run. */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** How many times slower than usual, for example "3.2x". */
export function timesSlower(test: SlowTest): string {
  if (test.usualMs === 0) return "n/a"; // can't divide by zero
  const times = test.currentMs / test.usualMs;
  return `${times.toFixed(1)}x`;
}
