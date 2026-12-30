import type { RunRecord } from "../record";

/** pass or fail in this run */
function resultIn(run: RunRecord, id: string): "pass" | "fail" | null {
  let result: "pass" | "fail" | null = null;
  for (const test of run.tests) {
    if (test.id !== id || test.status === "skipped") continue;
    if (test.status !== "passed") return "fail";
    result = "pass";
  }
  return result;
}
export function failingStreak(id: string, runs: RunRecord[]): number {
  let streak = 0;
  for (let i = runs.length - 1; i >= 0; i--) {
    const result = resultIn(runs[i], id);
    if (result === null) continue;
    if (result === "pass") break;
    streak++;
  }
  return streak;
}
