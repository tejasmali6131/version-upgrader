import path from "node:path";
import { simpleGit, type SimpleGit } from "simple-git";
import { createLogger } from "./logger.js";

const log = createLogger("git-ops");

/**
 * Create a simple-git instance scoped to a repo directory.
 */
export function createGit(repoPath: string): SimpleGit {
  return simpleGit(repoPath);
}

/**
 * Check if a directory is inside a git repository.
 */
export async function isGitRepo(repoPath: string): Promise<boolean> {
  try {
    const git = createGit(repoPath);
    await git.revparse(["--is-inside-work-tree"]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Get the current branch name.
 */
export async function getCurrentBranch(repoPath: string): Promise<string> {
  const git = createGit(repoPath);
  const branch = await git.revparse(["--abbrev-ref", "HEAD"]);
  return branch.trim();
}

/**
 * Create a new branch and check it out.
 * If the branch already exists, switch to it.
 */
export async function checkoutBranch(repoPath: string, branchName: string): Promise<void> {
  const git = createGit(repoPath);
  try {
    await git.checkoutLocalBranch(branchName);
    log.info("Created and checked out branch", { branch: branchName });
  } catch {
    // Branch might already exist
    await git.checkout(branchName);
    log.info("Checked out existing branch", { branch: branchName });
  }
}

/**
 * Stage and commit specific files with a message.
 */
export async function commitFiles(
  repoPath: string,
  files: string[],
  message: string,
): Promise<string> {
  const git = createGit(repoPath);

  // Use paths relative to the provided repoPath (not getRepoRoot)
  // to avoid Windows 8.3 short-name vs long-name path mismatches
  const relativePaths = files.map((f) => path.relative(repoPath, f));

  await git.add(relativePaths);
  const result = await git.commit(message, relativePaths);

  log.info("Committed", { message, files: relativePaths, hash: result.commit });
  return result.commit;
}

/**
 * Get the repo root directory (where .git lives).
 */
export async function getRepoRoot(repoPath: string): Promise<string> {
  const git = createGit(repoPath);
  const root = await git.revparse(["--show-toplevel"]);
  return root.trim();
}

/**
 * Revert specific files to their state at HEAD.
 * This is the safe revert mechanism for failed upgrades.
 */
export async function revertFiles(repoPath: string, files: string[]): Promise<void> {
  const git = createGit(repoPath);

  // Use paths relative to provided repoPath to avoid Windows short-name issues
  const relativePaths = files.map((f) => path.relative(repoPath, f));

  await git.checkout(["HEAD", "--", ...relativePaths]);
  log.info("Reverted files to HEAD", { files: relativePaths });
}

/**
 * Check if the working tree has uncommitted changes.
 */
export async function hasUncommittedChanges(repoPath: string): Promise<boolean> {
  const git = createGit(repoPath);
  const status = await git.status();
  return !status.isClean();
}

/**
 * Get the diff of staged or unstaged changes.
 */
export async function getDiff(repoPath: string, staged = false): Promise<string> {
  const git = createGit(repoPath);
  if (staged) {
    return git.diff(["--cached"]);
  }
  return git.diff();
}

/**
 * Get the list of files changed since a specific commit.
 */
export async function getChangedFilesSince(
  repoPath: string,
  commitHash: string,
): Promise<string[]> {
  const git = createGit(repoPath);
  const diff = await git.diff(["--name-only", `${commitHash}..HEAD`]);
  return diff.trim().split("\n").filter(Boolean);
}

/**
 * Get the latest commit hash.
 */
export async function getLatestCommitHash(repoPath: string): Promise<string> {
  const git = createGit(repoPath);
  const hash = await git.revparse(["HEAD"]);
  return hash.trim();
}

/**
 * Get the lockfile name for a given package manager.
 */
export function getLockfileName(pm: "npm" | "pnpm"): string {
  return pm === "pnpm" ? "pnpm-lock.yaml" : "package-lock.json";
}
