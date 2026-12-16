import type { GitApi, TreeChange } from "./github";
import type { RunRecord } from "./record";
import type { Storage } from "./storage";

const FOLDER = "runs";
const FILE_NAME = /^runs\/(\d+)-(\d+)\.json$/;

export interface BranchStorageOptions {
  branch?: string;
  /** Keep at most this many runs; older ones are deleted in the same commit as a new run. */
  historyLimit?: number;
  /** How many times to retry when another job updates the branch at the same moment. */
  maxRetries?: number;
}

/** Path for a run: runs/<runId>-<attempt>.json, so a re-run sits next to the first try. */
export function runPath(record: Pick<RunRecord, "runId" | "attempt">): string {
  return `${FOLDER}/${record.runId}-${record.attempt}.json`;
}

/** Sort key from a file name. Run IDs only go up, so this is the order runs happened in. */
function orderKey(path: string): [number, number] | null {
  const m = FILE_NAME.exec(path);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** Run files only, oldest first. Anything else in the folder is ignored. */
function sortRunFiles<T extends { path: string }>(files: T[]): T[] {
  return files
    .filter((f) => orderKey(f.path))
    .sort((a, b) => {
      const [ra, aa] = orderKey(a.path)!;
      const [rb, ab] = orderKey(b.path)!;
      return ra - rb || aa - ab;
    });
}

/**
 * Stores run history as JSON files on a branch of the user's own repo
 * (default `flaketrack-data`), so FlakeTrack needs no server or account.
 */
export class BranchStorage implements Storage {
  private readonly branch: string;
  private readonly historyLimit: number;
  private readonly maxRetries: number;

  constructor(
    private readonly api: GitApi,
    options: BranchStorageOptions = {},
  ) {
    this.branch = options.branch ?? "flaketrack-data";
    this.historyLimit = Math.max(1, options.historyLimit ?? 200);
    this.maxRetries = options.maxRetries ?? 3;
  }

  async saveRun(record: RunRecord): Promise<void> {
    const path = runPath(record);
    const content = JSON.stringify(record) + "\n";
    const message = `Add run ${record.runId} attempt ${record.attempt}`;

    for (let i = 0; i < this.maxRetries; i++) {
      const head = await this.api.getBranchHead(this.branch);

      if (!head) {
        // First run ever: start an orphan branch (no parent commit, so none of the
        // repo's code comes along, only the history files).
        const tree = await this.api.createTree([{ path, content }]);
        const commit = await this.api.createCommit(message, tree, []);
        if (await this.api.createBranch(this.branch, commit)) return;
        continue; // another job created the branch first; try again on top of it
      }

      const existing = sortRunFiles(
        await this.api.listFiles(head.treeSha, FOLDER),
      ).filter((f) => f.path !== path);
      const overLimit = existing.length + 1 - this.historyLimit;
      const removals: TreeChange[] =
        overLimit > 0
          ? existing
              .slice(0, overLimit)
              .map((f) => ({ path: f.path, sha: null }))
          : [];

      const tree = await this.api.createTree(
        [{ path, content }, ...removals],
        head.treeSha,
      );
      const commit = await this.api.createCommit(message, tree, [
        head.commitSha,
      ]);
      if (await this.api.updateBranch(this.branch, commit)) return;
      // The branch moved while we worked (another job saved a run). Re-read and retry.
    }

    throw new Error(
      `Could not save run history to "${this.branch}" after ${this.maxRetries} tries: the branch kept changing.`,
    );
  }

  async loadRecentRuns(limit: number): Promise<RunRecord[]> {
    const head = await this.api.getBranchHead(this.branch);
    if (!head) return [];

    const files = sortRunFiles(
      await this.api.listFiles(head.treeSha, FOLDER),
    ).slice(-limit);
    const records = await Promise.all(
      files.map(async (f) => {
        try {
          return JSON.parse(await this.api.readFile(f.sha)) as RunRecord;
        } catch {
          return null; // skip a damaged file instead of failing the whole run
        }
      }),
    );
    return records.filter((r): r is RunRecord => r !== null);
  }
}
