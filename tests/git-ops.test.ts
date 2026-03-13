import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdir, writeFile, rm, realpath } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { simpleGit } from "simple-git";
import {
  isGitRepo,
  getCurrentBranch,
  checkoutBranch,
  commitFiles,
  revertFiles,
  hasUncommittedChanges,
  getRepoRoot,
  getLockfileName,
} from "../src/git-ops.js";

let tmpDir: string;

beforeEach(async () => {
  const rawTmpDir = path.join(
    os.tmpdir(),
    `depshield-git-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  await mkdir(rawTmpDir, { recursive: true });
  // Resolve Windows 8.3 short names to canonical long form
  tmpDir = await realpath(rawTmpDir);
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

async function initGitRepo(): Promise<void> {
  const git = simpleGit(tmpDir);
  await git.init();
  await git.addConfig("user.name", "Test User");
  await git.addConfig("user.email", "test@example.com");
  // Create initial commit so HEAD exists
  await writeFile(path.join(tmpDir, "README.md"), "# Test\n");
  await git.add(".");
  await git.commit("initial commit");
}

describe("isGitRepo", () => {
  it("returns true for a git repository", async () => {
    await initGitRepo();
    expect(await isGitRepo(tmpDir)).toBe(true);
  });

  it("returns false for a non-git directory", async () => {
    expect(await isGitRepo(tmpDir)).toBe(false);
  });
});

describe("getCurrentBranch", () => {
  it("returns the current branch name", async () => {
    await initGitRepo();
    const branch = await getCurrentBranch(tmpDir);
    // Default branch can be 'main' or 'master' depending on git config
    expect(["main", "master"]).toContain(branch);
  });
});

describe("checkoutBranch", () => {
  it("creates and checks out a new branch", async () => {
    await initGitRepo();
    await checkoutBranch(tmpDir, "feature-test");
    const branch = await getCurrentBranch(tmpDir);
    expect(branch).toBe("feature-test");
  });
});

describe("commitFiles", () => {
  it("stages and commits specified files", async () => {
    await initGitRepo();

    const filePath = path.join(tmpDir, "test.txt");
    await writeFile(filePath, "hello world\n");

    const hash = await commitFiles(tmpDir, [filePath], "test commit");

    expect(hash).toBeTruthy();
    expect(hash.length).toBeGreaterThan(0);

    // Verify it was committed
    const git = simpleGit(tmpDir);
    const log = await git.log({ maxCount: 1 });
    expect(log.latest?.message).toBe("test commit");
  });
});

describe("revertFiles", () => {
  it("reverts files to HEAD state", async () => {
    await initGitRepo();

    const filePath = path.join(tmpDir, "README.md");
    // Modify the file
    await writeFile(filePath, "MODIFIED\n");

    // Revert
    await revertFiles(tmpDir, [filePath]);

    // Should be back to original (normalize line endings for Windows)
    const { readFile } = await import("node:fs/promises");
    const content = await readFile(filePath, "utf-8");
    expect(content.replace(/\r\n/g, "\n")).toBe("# Test\n");
  });
});

describe("hasUncommittedChanges", () => {
  it("returns false for a clean working tree", async () => {
    await initGitRepo();
    expect(await hasUncommittedChanges(tmpDir)).toBe(false);
  });

  it("returns true when files are modified", async () => {
    await initGitRepo();
    await writeFile(path.join(tmpDir, "README.md"), "changed\n");
    expect(await hasUncommittedChanges(tmpDir)).toBe(true);
  });

  it("returns true when new untracked files exist", async () => {
    await initGitRepo();
    await writeFile(path.join(tmpDir, "new-file.txt"), "new\n");
    expect(await hasUncommittedChanges(tmpDir)).toBe(true);
  });
});

describe("getRepoRoot", () => {
  it("returns the repo root directory", async () => {
    await initGitRepo();
    const root = await getRepoRoot(tmpDir);
    // Case-insensitive comparison due to Windows 8.3 short name resolution
    expect(path.normalize(root).toLowerCase()).toBe(path.normalize(tmpDir).toLowerCase());
  });
});

describe("getLockfileName", () => {
  it("returns package-lock.json for npm", () => {
    expect(getLockfileName("npm")).toBe("package-lock.json");
  });

  it("returns pnpm-lock.yaml for pnpm", () => {
    expect(getLockfileName("pnpm")).toBe("pnpm-lock.yaml");
  });
});
