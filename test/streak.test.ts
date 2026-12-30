import { expect, it } from "vitest";
import { failingStreak } from "../src/core/streak";
import type { RunRecord } from "../src/record";
import type { TestStatus } from "../src/types";

function run(status: TestStatus): RunRecord {
  return {
    repo: "o/r",
    commitSha: "c1",
    runId: 1,
    attempt: 1,
    branch: "main",
    workflow: "CI",
    timestamp: "2026-12-30T00:00:00.000Z",
    tests: [{ id: "a::x", status, durationMs: 1 }],
  };
}

it("counts failures since the last pass", () => {
  const runs = [run("passed"), run("failed"), run("failed")];
  expect(failingStreak("a::x", runs)).toBe(2);
});
it("is 0 when the newest run passed", () => {
  const runs = [run("failed"), run("passed")];
  expect(failingStreak("a::x", runs)).toBe(0);
});
