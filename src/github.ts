import * as github from "@actions/github";

/** A file to add (content) or remove (sha: null) when building a new tree. */
export type TreeChange =
  { path: string; content: string } | { path: string; sha: null };

/**
 * The few Git operations FlakeTrack needs. All GitHub API access goes through
 * this interface, so tests can swap in a fake instead of calling GitHub.
 */
export interface GitApi {
  /** Latest commit and tree on a branch, or null if the branch doesn't exist. */
  getBranchHead(
    branch: string,
  ): Promise<{ commitSha: string; treeSha: string } | null>;
  /** Files (path + blob sha) inside a folder of a tree. */
  listFiles(
    treeSha: string,
    folder: string,
  ): Promise<{ path: string; sha: string }[]>;
  readFile(blobSha: string): Promise<string>;
  /** Builds a new tree from changes, on top of baseTree if given. Returns the tree sha. */
  createTree(changes: TreeChange[], baseTree?: string): Promise<string>;
  createCommit(
    message: string,
    treeSha: string,
    parents: string[],
  ): Promise<string>;
  /** Creates the branch. Returns false if it already exists (someone else created it first). */
  createBranch(branch: string, commitSha: string): Promise<boolean>;
  /** Moves the branch forward. Returns false if it moved since we read it, so the caller can retry. */
  updateBranch(branch: string, commitSha: string): Promise<boolean>;
}

type Octokit = ReturnType<typeof github.getOctokit>;

function status(err: unknown): number | undefined {
  return (err as { status?: number }).status;
}

export function createGitApi(
  token: string,
  owner: string,
  repo: string,
): GitApi {
  const { git }: Octokit["rest"] = github.getOctokit(token).rest;
  const base = { owner, repo };

  return {
    async getBranchHead(branch) {
      try {
        const ref = await git.getRef({ ...base, ref: `heads/${branch}` });
        const commit = await git.getCommit({
          ...base,
          commit_sha: ref.data.object.sha,
        });
        return { commitSha: commit.data.sha, treeSha: commit.data.tree.sha };
      } catch (err) {
        if (status(err) === 404) return null;
        throw err;
      }
    },

    async listFiles(treeSha, folder) {
      const tree = await git.getTree({
        ...base,
        tree_sha: treeSha,
        recursive: "true",
      });
      return tree.data.tree
        .filter(
          (e) => e.type === "blob" && e.path?.startsWith(`${folder}/`) && e.sha,
        )
        .map((e) => ({ path: e.path as string, sha: e.sha as string }));
    },

    async readFile(blobSha) {
      const blob = await git.getBlob({ ...base, file_sha: blobSha });
      return Buffer.from(blob.data.content, "base64").toString("utf8");
    },

    async createTree(changes, baseTree) {
      const tree = changes.map((c) =>
        "content" in c
          ? {
              path: c.path,
              mode: "100644" as const,
              type: "blob" as const,
              content: c.content,
            }
          : {
              path: c.path,
              mode: "100644" as const,
              type: "blob" as const,
              sha: null,
            },
      );
      const res = await git.createTree({
        ...base,
        tree,
        ...(baseTree ? { base_tree: baseTree } : {}),
      });
      return res.data.sha;
    },

    async createCommit(message, treeSha, parents) {
      const res = await git.createCommit({
        ...base,
        message,
        tree: treeSha,
        parents,
      });
      return res.data.sha;
    },

    async createBranch(branch, commitSha) {
      try {
        await git.createRef({
          ...base,
          ref: `refs/heads/${branch}`,
          sha: commitSha,
        });
        return true;
      } catch (err) {
        if (status(err) === 422) return false;
        throw err;
      }
    },

    async updateBranch(branch, commitSha) {
      try {
        await git.updateRef({
          ...base,
          ref: `heads/${branch}`,
          sha: commitSha,
          force: false,
        });
        return true;
      } catch (err) {
        if (status(err) === 422) return false;
        throw err;
      }
    },
  };
}
