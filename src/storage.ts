import type { RunRecord } from "./record";

/**
 * Where run history lives. BranchStorage keeps it in the user's own repo;
 * a ServerStorage for the optional dashboard can implement the same two methods later.
 */
export interface Storage {
  saveRun(record: RunRecord): Promise<void>;
  /** The most recent runs, oldest first. */
  loadRecentRuns(limit: number): Promise<RunRecord[]>;
}
