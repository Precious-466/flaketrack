import type { RunRecord } from "../record";
import type { TestStatus } from "../types";

/** Fewer runs than this and a flip rate says more about luck than about the test. */
export const MIN_RUNS_FOR_SCORE = 5;

const isFail = (s: TestStatus) => s === "failed" || s === "error";

export interface FlakyTest {
  id: string;
  /** Commits on which this test both passed and failed. */
  commits: string[];
}

/**
 * The basic rule: a test is flaky if, on the same commit, it both passed and failed.
 * Same commit means same code, so the only thing that changed is luck
 * (timing, ordering, network...). Skipped results are ignored.
 */
export function findFlakyTests(runs: RunRecord[]): FlakyTest[] {
  const seen = new Map<string, { passed: boolean; failed: boolean }>(); // key: commit + test id
  for (const run of runs) {
    for (const t of run.tests) {
      if (t.status === "skipped") continue;
      const key = `${run.commitSha}\u0000${t.id}`;
      const entry = seen.get(key) ?? { passed: false, failed: false };
      if (t.status === "passed") entry.passed = true;
      if (isFail(t.status)) entry.failed = true;
      seen.set(key, entry);
    }
  }

  const byTest = new Map<string, string[]>();
  for (const [key, { passed, failed }] of seen) {
    if (!passed || !failed) continue;
    const [commit, id] = key.split("\u0000");
    byTest.set(id, [...(byTest.get(id) ?? []), commit]);
  }
  return [...byTest]
    .map(([id, commits]) => ({ id, commits }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export interface TestScore {
  id: string;
  /** Runs where the test passed or failed (skips don't count). */
  runs: number;
  failures: number;
  /** Times the result changed from pass to fail or back between consecutive runs. */
  flips: number;
  /** flips / (runs - 1): 0 = always the same result, 1 = changes every run. */
  flipRate: number;
}

/**
 * Flip rate over recent runs (given oldest first). A test that fails steadily
 * after a real bug flips once; a flaky test keeps flipping, even across commits.
 */
export function scoreTests(runs: RunRecord[]): TestScore[] {
  const history = new Map<string, boolean[]>(); // test id -> passed? per run
  for (const run of runs) {
    for (const t of run.tests) {
      if (t.status === "skipped") continue;
      history.set(t.id, [...(history.get(t.id) ?? []), t.status === "passed"]);
    }
  }

  return [...history].map(([id, results]) => {
    let flips = 0;
    for (let i = 1; i < results.length; i++)
      if (results[i] !== results[i - 1]) flips++;
    return {
      id,
      runs: results.length,
      failures: results.filter((passed) => !passed).length,
      flips,
      flipRate: results.length > 1 ? flips / (results.length - 1) : 0,
    };
  });
}

/** Tests with enough history whose flip rate reaches the threshold, flakiest first. */
export function flakiestTests(
  scores: TestScore[],
  threshold: number,
): TestScore[] {
  return scores
    .filter((s) => s.runs >= MIN_RUNS_FOR_SCORE && s.flipRate >= threshold)
    .sort(
      (a, b) =>
        b.flipRate - a.flipRate || b.runs - a.runs || a.id.localeCompare(b.id),
    );
}

export interface FailureReport {
  /** Failing now, and known to be flaky: probably not your change. */
  flakyFailures: string[];
  /** Failing now, with no sign of flakiness: look at these first. */
  newFailures: string[];
}

/**
 * Splits the current run's failures into "known flaky" and "new failure".
 * `history` should include the current run, so a pass-then-fail re-run is caught.
 */
export function classifyFailures(
  current: RunRecord,
  history: RunRecord[],
  threshold: number,
): FailureReport {
  const flaky = new Set([
    ...findFlakyTests(history).map((f) => f.id),
    ...flakiestTests(scoreTests(history), threshold).map((s) => s.id),
  ]);

  const failing = [
    ...new Set(current.tests.filter((t) => isFail(t.status)).map((t) => t.id)),
  ].sort();
  return {
    flakyFailures: failing.filter((id) => flaky.has(id)),
    newFailures: failing.filter((id) => !flaky.has(id)),
  };
}
