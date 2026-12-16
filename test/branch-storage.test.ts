import { describe, expect, it } from "vitest";
import { BranchStorage, runPath } from "../src/branch-storage";
import type { GitApi, TreeChange } from "../src/github";
import type { RunRecord } from "../src/record";

/** An in-memory stand-in for GitHub: branches point at commits, commits at trees of files. */
class FakeGit implements GitApi {
  branches = new Map<string, string>();
  commits = new Map<string, { tree: string; parents: string[] }>();
  trees = new Map<string, Map<string, string>>(); // tree sha -> (path -> blob sha)
  blobs = new Map<string, string>();
  private n = 0;
  /** Simulate another job saving first: the next N updates are rejected. */
  rejectUpdates = 0;

  private id(prefix: string) {
    return `${prefix}${++this.n}`;
  }

  async getBranchHead(branch: string) {
    const commitSha = this.branches.get(branch);
    return commitSha
      ? { commitSha, treeSha: this.commits.get(commitSha)!.tree }
      : null;
  }
  async listFiles(treeSha: string, folder: string) {
    return [...this.trees.get(treeSha)!]
      .filter(([p]) => p.startsWith(`${folder}/`))
      .map(([path, sha]) => ({ path, sha }));
  }
  async readFile(blobSha: string) {
    return this.blobs.get(blobSha)!;
  }
  async createTree(changes: TreeChange[], baseTree?: string) {
    const files = new Map(baseTree ? this.trees.get(baseTree) : []);
    for (const c of changes) {
      if ("content" in c) {
        const blob = this.id("b");
        this.blobs.set(blob, c.content);
        files.set(c.path, blob);
      } else {
        files.delete(c.path);
      }
    }
    const sha = this.id("t");
    this.trees.set(sha, files);
    return sha;
  }
  async createCommit(_message: string, tree: string, parents: string[]) {
    const sha = this.id("c");
    this.commits.set(sha, { tree, parents });
    return sha;
  }
  async createBranch(branch: string, commitSha: string) {
    if (this.branches.has(branch)) return false;
    this.branches.set(branch, commitSha);
    return true;
  }
  async updateBranch(branch: string, commitSha: string) {
    if (this.rejectUpdates > 0) {
      this.rejectUpdates--;
      return false;
    }
    this.branches.set(branch, commitSha);
    return true;
  }
  filesOn(branch: string) {
    const head = this.branches.get(branch)!;
    return [...this.trees.get(this.commits.get(head)!.tree)!.keys()].sort();
  }
}

const record = (runId: number, attempt = 1): RunRecord => ({
  repo: "o/r",
  commitSha: "abc",
  runId,
  attempt,
  branch: "main",
  workflow: "CI",
  timestamp: "2026-12-16T00:00:00.000Z",
  tests: [{ id: "a::x", status: "passed", durationMs: 3 }],
});

describe("BranchStorage", () => {
  it("names files by run ID and attempt", () => {
    expect(runPath({ runId: 42, attempt: 2 })).toBe("runs/42-2.json");
  });

  it("creates the data branch as an orphan on the first save", async () => {
    const git = new FakeGit();
    await new BranchStorage(git).saveRun(record(1));
    const head = git.branches.get("flaketrack-data")!;
    expect(git.commits.get(head)!.parents).toEqual([]);
    expect(git.filesOn("flaketrack-data")).toEqual(["runs/1-1.json"]);
  });

  it("adds later runs on top, keeping re-runs side by side", async () => {
    const git = new FakeGit();
    const storage = new BranchStorage(git);
    await storage.saveRun(record(1));
    await storage.saveRun(record(1, 2));
    await storage.saveRun(record(2));
    expect(git.filesOn("flaketrack-data")).toEqual([
      "runs/1-1.json",
      "runs/1-2.json",
      "runs/2-1.json",
    ]);
  });

  it("deletes the oldest runs beyond the history limit in the same commit", async () => {
    const git = new FakeGit();
    const storage = new BranchStorage(git, { historyLimit: 2 });
    for (const id of [1, 2, 3, 10]) await storage.saveRun(record(id));
    expect(git.filesOn("flaketrack-data")).toEqual([
      "runs/10-1.json",
      "runs/3-1.json",
    ]);
  });

  it("retries when another job updated the branch at the same moment", async () => {
    const git = new FakeGit();
    const storage = new BranchStorage(git);
    await storage.saveRun(record(1));
    git.rejectUpdates = 2;
    await storage.saveRun(record(2));
    expect(git.filesOn("flaketrack-data")).toContain("runs/2-1.json");
  });

  it("gives up with a clear error after too many conflicts", async () => {
    const git = new FakeGit();
    const storage = new BranchStorage(git, { maxRetries: 2 });
    await storage.saveRun(record(1));
    git.rejectUpdates = 5;
    await expect(storage.saveRun(record(2))).rejects.toThrow(/kept changing/);
  });

  it("loads the most recent runs, oldest first", async () => {
    const git = new FakeGit();
    const storage = new BranchStorage(git);
    for (const id of [9, 10, 11]) await storage.saveRun(record(id));
    const runs = await storage.loadRecentRuns(2);
    expect(runs.map((r) => r.runId)).toEqual([10, 11]);
  });

  it("returns no history when the branch doesn't exist yet", async () => {
    expect(await new BranchStorage(new FakeGit()).loadRecentRuns(10)).toEqual(
      [],
    );
  });

  it("skips a damaged file instead of failing", async () => {
    const git = new FakeGit();
    const storage = new BranchStorage(git);
    await storage.saveRun(record(1));
    await storage.saveRun(record(2));
    const head = git.branches.get("flaketrack-data")!;
    const files = git.trees.get(git.commits.get(head)!.tree)!;
    git.blobs.set(files.get("runs/1-1.json")!, "{not json");
    expect((await storage.loadRecentRuns(10)).map((r) => r.runId)).toEqual([2]);
  });
});
