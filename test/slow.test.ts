import { describe, expect, it } from "vitest";
import {
  findSlowTests,
  MIN_RUNS_FOR_BASELINE,
  MIN_SLOWDOWN_MS,
  timesSlower,
} from "../src/core/slow";
import type { RecordedTest, RunRecord } from "../src/record";

let nextRun = 1;
function run(tests: RecordedTest[], workflow = "CI"): RunRecord {
  return {
    repo: "o/r",
    commitSha: "c1",
    runId: nextRun++,
    attempt: 1,
    branch: "main",
    workflow,
    timestamp: "2026-12-30T00:00:00.000Z",
    tests,
  };
}

const passed = (durationMs: number, id = "a::x"): RecordedTest => ({
  id,
  status: "passed",
  durationMs,
});
const runsOf = (...durations: number[]) =>
  durations.map((ms) => run([passed(ms)]));

describe("findSlowTests", () => {
  const steady = runsOf(1000, 1000, 1000, 1000, 1000);

  it("flags a test at exactly the factor, but not just below it", () => {
    expect(findSlowTests(run([passed(2000)]), steady, 2)).toEqual([
      { id: "a::x", usualMs: 1000, currentMs: 2000 },
    ]);
    expect(findSlowTests(run([passed(1999)]), steady, 2)).toEqual([]);
  });

  it("needs enough earlier runs, not counting the current one", () => {
    const current = run([passed(9000)]);
    const tooFew = steady.slice(0, MIN_RUNS_FOR_BASELINE - 1);
    expect(findSlowTests(current, [...tooFew, current], 2)).toEqual([]);
    expect(findSlowTests(current, [...steady, current], 2)).toHaveLength(1);
  });

  it("counts an earlier attempt of the same run as history", () => {
    const first = run([passed(1000)]);
    const rerun = { ...first, attempt: 2, tests: [passed(5000)] };
    const history = [...steady.slice(1), first];
    expect(findSlowTests(rerun, history, 2)).toHaveLength(1);
  });

  it("ignores slowdowns too small to matter", () => {
    const fast = runsOf(10, 10, 10, 10, 10);
    const justUnder = 10 + MIN_SLOWDOWN_MS - 1;
    expect(findSlowTests(run([passed(justUnder)]), fast, 2)).toEqual([]);
    expect(findSlowTests(run([passed(justUnder + 1)]), fast, 2)).toHaveLength(1);
  });

  it("uses the median, so one slow run does not hide a slowdown", () => {
    const history = runsOf(1000, 60000, 1000, 1200, 1100, 1200);
    expect(findSlowTests(run([passed(3000)]), history, 2)).toEqual([
      { id: "a::x", usualMs: 1150, currentMs: 3000 },
    ]);
  });

  it("ignores failed results, both now and in history", () => {
    const failed: RecordedTest = {
      id: "a::x",
      status: "failed",
      durationMs: 30000,
    };
    expect(findSlowTests(run([failed]), steady, 2)).toEqual([]);
    const history = [...steady.slice(1), run([failed])];
    expect(findSlowTests(run([passed(9000)]), history, 2)).toEqual([]);
  });

  it("does not compare against other workflows", () => {
    const nightly = steady.map((r) => ({ ...r, workflow: "Nightly" }));
    expect(findSlowTests(run([passed(9000)]), nightly, 2)).toEqual([]);
  });

  it("puts the biggest slowdown first", () => {
    const history = Array.from({ length: 5 }, () =>
      run([passed(100, "a::small"), passed(2000, "a::big")]),
    );
    const current = run([passed(1100, "a::small"), passed(8000, "a::big")]);
    expect(findSlowTests(current, history, 2).map((t) => t.id)).toEqual([
      "a::big",
      "a::small",
    ]);
  });

  it("is turned off by a factor of 0", () => {
    expect(findSlowTests(run([passed(9000)]), steady, 0)).toEqual([]);
  });
});

describe("timesSlower", () => {
  it("shows how many times slower the test was", () => {
    const test = { id: "a::x", usualMs: 1000, currentMs: 3200 };
    expect(timesSlower(test)).toBe("3.2x");
  });

  it("does not divide by zero", () => {
    const test = { id: "a::x", usualMs: 0, currentMs: 800 };
    expect(timesSlower(test)).toBe("n/a");
  });
});
