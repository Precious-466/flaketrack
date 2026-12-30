import * as core from "@actions/core";
import * as github from "@actions/github";
import * as glob from "@actions/glob";
import { readFile } from "node:fs/promises";
import { BranchStorage } from "./branch-storage";
import {
  classifyFailures,
  findFlakyTests,
  flakiestTests,
  scoreTests,
} from "./core/detect";
import { findSlowTests, timesSlower } from "./core/slow";
import { createGitApi } from "./github";
import { parseJUnit, summarise } from "./parser";
import { toRunRecord } from "./record";
import type { RunMeta, RunRecord } from "./record";
import type { TestResult } from "./types";

async function run(): Promise<void> {
  const patterns = core.getInput("report-paths", { required: true });
  const globber = await glob.create(patterns, { followSymbolicLinks: false });
  const files = await globber.glob();

  if (files.length === 0) {
    core.warning(`No JUnit reports matched: ${patterns}`);
    return;
  }

  const results: TestResult[] = [];
  for (const file of files) {
    try {
      results.push(...parseJUnit(await readFile(file, "utf8")));
      core.info(`Parsed ${file}`);
    } catch (err) {
      core.warning(`Skipping ${file}: ${(err as Error).message}`);
    }
  }

  const s = summarise(results);
  core.setOutput("total", s.total);
  core.setOutput("failed", s.failed + s.error);

  const threshold = numberInput("flaky-threshold", 0.3);
  const current = toRunRecord(runMeta(), results);
  const history = await loadHistory(current);

  const report = classifyFailures(current, history, threshold);
  const flakyNow = findFlakyTests(history);
  const flakiest = flakiestTests(scoreTests(history), threshold).slice(0, 10);
  const slow = findSlowTests(current, history, numberInput("slow-factor", 2));

  core.setOutput("new-failures", report.newFailures.length);
  core.setOutput("flaky-failures", report.flakyFailures.length);
  core.setOutput(
    "flaky-tests",
    new Set([...flakyNow.map((f) => f.id), ...flakiest.map((f) => f.id)]).size,
  );

  core.setOutput("slow-tests", slow.length);

  const summary = core.summary
    .addHeading("FlakeTrack", 2)
    .addTable([
      [
        { data: "Total", header: true },
        { data: "Passed", header: true },
        { data: "Failed", header: true },
        { data: "Errored", header: true },
        { data: "Skipped", header: true },
      ],
      [
        String(s.total),
        String(s.passed),
        String(s.failed),
        String(s.error),
        String(s.skipped),
      ],
    ])
    .addRaw(`<p>Compared against ${history.length} run(s) of history.</p>`);

  const messages = new Map(results.map((r) => [r.id, r.message]));
  const line = (id: string) =>
    `<code>${escapeHtml(id)}</code>${messages.get(id) ? ` — ${escapeHtml(messages.get(id)!)}` : ""}`;

  if (report.newFailures.length > 0) {
    summary
      .addHeading("New failures", 3)
      .addList(report.newFailures.slice(0, 20).map(line));
  }
  if (report.flakyFailures.length > 0) {
    summary
      .addHeading("Failures from known flaky tests", 3)
      .addRaw(
        "<p>These tests have passed and failed on the same code before, so this failure is probably not caused by your change.</p>",
      )
      .addList(report.flakyFailures.slice(0, 20).map(line));
  }
  if (flakiest.length > 0) {
    summary.addHeading("Flakiest tests", 3).addTable([
      [
        { data: "Test", header: true },
        { data: "Flip rate", header: true },
        { data: "Failures / runs", header: true },
      ],
      ...flakiest.map((t) => [
        `<code>${escapeHtml(t.id)}</code>`,
        `${Math.round(t.flipRate * 100)}%`,
        `${t.failures} / ${t.runs}`,
      ]),
    ]);
  }
  if (slow.length > 0) {
    summary.addHeading("Slower than usual", 3).addTable([
      [
        { data: "Test", header: true },
        { data: "Usual", header: true },
        { data: "This run", header: true },
        { data: "Slower by", header: true },
      ],
      ...slow
        .slice(0, 10)
        .map((t) => [
          `<code>${escapeHtml(t.id)}</code>`,
          seconds(t.usualMs),
          seconds(t.currentMs),
          timesSlower(t),
        ]),
    ]);
  }
  await summary.write();
}

/** Saves the current run, then loads recent history. Never fails the user's CI over storage. */
async function loadHistory(current: RunRecord): Promise<RunRecord[]> {
  if (core.getInput("save-history").trim().toLowerCase() === "false") {
    core.info(
      "History is turned off (save-history: false); checking this run on its own.",
    );
    return [current];
  }
  if (!process.env.GITHUB_REPOSITORY) {
    core.info("Not running in GitHub Actions; checking this run on its own.");
    return [current];
  }

  const token = core.getInput("github-token");
  const storage = new BranchStorage(
    createGitApi(token, github.context.repo.owner, github.context.repo.repo),
    {
      historyLimit: numberInput("history-limit", 200),
    },
  );

  let saved = false;
  try {
    await storage.saveRun(current);
    saved = true;
  } catch (err) {
    core.warning(
      `Could not save run history: ${(err as Error).message}. ` +
        "Give the workflow 'permissions: contents: write' so FlakeTrack can write to the flaketrack-data branch.",
    );
  }

  try {
    const runs = await storage.loadRecentRuns(
      numberInput("history-limit", 200),
    );
    const isCurrent = (r: RunRecord) =>
      r.runId === current.runId && r.attempt === current.attempt;
    return saved && runs.some(isCurrent)
      ? runs
      : [...runs.filter((r) => !isCurrent(r)), current];
  } catch (err) {
    core.warning(`Could not read run history: ${(err as Error).message}`);
    return [current];
  }
}

function runMeta(): RunMeta {
  const ctx = github.context;
  return {
    repo: process.env.GITHUB_REPOSITORY ?? "local",
    commitSha: ctx.sha ?? "local",
    runId: ctx.runId || 0,
    attempt: ctx.runAttempt || 1,
    branch: process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME || "",
    workflow: ctx.workflow ?? "",
    timestamp: new Date().toISOString(),
  };
}

function numberInput(name: string, fallback: number): number {
  const raw = core.getInput(name);
  const value = Number(raw);
  if (raw === "" || Number.isNaN(value)) return fallback;
  return value;
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(2)}s`;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

run().catch((err) => core.setFailed((err as Error).message));
