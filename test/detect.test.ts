import { describe, expect, it } from "vitest";
import {
  classifyFailures,
  findFlakyTests,
  flakiestTests,
  scoreTests,
  MIN_RUNS_FOR_SCORE,
} from "../src/core/detect";
import type { RunRecord } from "../src/record";
import type { TestStatus } from "../src/types";

let nextRun = 1;
function run(
  commitSha: string,
  tests: Record<string, TestStatus>,
  attempt = 1,
): RunRecord {
  return {
    repo: "o/r",
    commitSha,
    runId: nextRun++,
    attempt,
    branch: "main",
    workflow: "CI",
    timestamp: "2026-12-16T00:00:00.000Z",
    tests: Object.entries(tests).map(([id, status]) => ({
      id,
      status,
      durationMs: 1,
    })),
  };
}

describe("findFlakyTests", () => {
  it("flags a test that passed and failed on the same commit (a re-run)", () => {
    const runs = [
      run("c1", { "a::x": "failed", "a::y": "passed" }),
      run("c1", { "a::x": "passed", "a::y": "passed" }, 2),
    ];
    expect(findFlakyTests(runs)).toEqual([{ id: "a::x", commits: ["c1"] }]);
  });

  it("does not flag a test that only fails", () => {
    const runs = [
      run("c1", { "a::x": "failed" }),
      run("c1", { "a::x": "failed" }, 2),
    ];
    expect(findFlakyTests(runs)).toEqual([]);
  });

  it("does not flag a test that passed on one commit and failed on another (that's a code change)", () => {
    const runs = [
      run("c1", { "a::x": "passed" }),
      run("c2", { "a::x": "failed" }),
    ];
    expect(findFlakyTests(runs)).toEqual([]);
  });

  it("ignores skipped results", () => {
    const runs = [
      run("c1", { "a::x": "skipped" }),
      run("c1", { "a::x": "failed" }, 2),
    ];
    expect(findFlakyTests(runs)).toEqual([]);
  });

  it("treats an error like a failure", () => {
    const runs = [
      run("c1", { "a::x": "error" }),
      run("c1", { "a::x": "passed" }, 2),
    ];
    expect(findFlakyTests(runs).map((f) => f.id)).toEqual(["a::x"]);
  });
});

describe("scoreTests", () => {
  it("counts flips between consecutive runs", () => {
    const runs = ["passed", "failed", "passed", "passed", "failed"].map(
      (s, i) => run(`c${i}`, { "a::x": s as TestStatus }),
    );
    const [score] = scoreTests(runs);
    expect(score).toMatchObject({
      id: "a::x",
      runs: 5,
      failures: 2,
      flips: 3,
      flipRate: 0.75,
    });
  });

  it("gives a steady test a flip rate of 0, and a real break a low one", () => {
    const steady = Array.from({ length: 6 }, (_, i) =>
      run(`s${i}`, {
        "a::ok": "passed",
        "a::broke": i < 5 ? "passed" : "failed",
      }),
    );
    const scores = Object.fromEntries(
      scoreTests(steady).map((s) => [s.id, s.flipRate]),
    );
    expect(scores["a::ok"]).toBe(0);
    expect(scores["a::broke"]).toBeCloseTo(0.2);
  });
});

describe("flakiestTests", () => {
  it("needs enough runs before trusting a flip rate", () => {
    const few = Array.from({ length: MIN_RUNS_FOR_SCORE - 1 }, (_, i) =>
      run(`f${i}`, { "a::x": i % 2 ? "failed" : "passed" }),
    );
    expect(flakiestTests(scoreTests(few), 0.3)).toEqual([]);

    const enough = [...few, run("f9", { "a::x": "failed" })];
    expect(flakiestTests(scoreTests(enough), 0.3).map((t) => t.id)).toEqual([
      "a::x",
    ]);
  });
});

describe("classifyFailures", () => {
  it("splits failures into known flaky and new", () => {
    const earlier = run("c1", { "a::flaky": "passed", "a::bug": "passed" });
    const rerun = run("c1", { "a::flaky": "failed", "a::bug": "passed" }, 2);
    const current = run("c2", { "a::flaky": "failed", "a::bug": "failed" });
    expect(classifyFailures(current, [earlier, rerun, current], 0.3)).toEqual({
      flakyFailures: ["a::flaky"],
      newFailures: ["a::bug"],
    });
  });

  it("catches flakiness inside the current run's own re-run", () => {
    const first = run("c1", { "a::x": "passed" });
    const current = run("c1", { "a::x": "failed" }, 2);
    expect(
      classifyFailures(current, [first, current], 0.3).flakyFailures,
    ).toEqual(["a::x"]);
  });

  it("reports nothing when everything passes", () => {
    const current = run("c1", { "a::x": "passed" });
    expect(classifyFailures(current, [current], 0.3)).toEqual({
      flakyFailures: [],
      newFailures: [],
    });
  });
});
