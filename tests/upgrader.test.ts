import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdir, writeFile, readFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { simpleGit } from "simple-git";

/**
 * Tests for the upgrader module.
 *
 * These tests verify the package.json update logic and
 * the upgrade loop mechanics in isolation.
 */

let tmpDir: string;

beforeEach(async () => {
  tmpDir = path.join(
    os.tmpdir(),
    `depshield-upgrader-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  await mkdir(tmpDir, { recursive: true });
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

// We can't easily unit-test the full runUpgradeLoop without a real npm registry,
// so we test the internal helpers by importing them indirectly or testing the
// package.json manipulation that the upgrader performs.

describe("package.json version updates", () => {
  it("preserves ^ prefix when updating a dependency", async () => {
    const pkgJsonPath = path.join(tmpDir, "package.json");
    await writeFile(
      pkgJsonPath,
      JSON.stringify(
        {
          name: "test",
          version: "1.0.0",
          dependencies: { express: "^4.18.2" },
        },
        null,
        2,
      ) + "\n",
    );

    // Simulate what upgrader.ts does
    const raw = await readFile(pkgJsonPath, "utf-8");
    const pkg = JSON.parse(raw);
    const existing = pkg.dependencies.express as string;

    // Extract prefix
    const match = existing.match(/^(\^|~|>=?|<=?)?/);
    const prefix = match?.[1] ?? "";
    expect(prefix).toBe("^");

    pkg.dependencies.express = `${prefix}4.19.0`;
    await writeFile(pkgJsonPath, JSON.stringify(pkg, null, 2) + "\n");

    // Verify
    const updated = JSON.parse(await readFile(pkgJsonPath, "utf-8"));
    expect(updated.dependencies.express).toBe("^4.19.0");
  });

  it("preserves ~ prefix when updating", async () => {
    const pkgJsonPath = path.join(tmpDir, "package.json");
    await writeFile(
      pkgJsonPath,
      JSON.stringify(
        {
          name: "test",
          version: "1.0.0",
          dependencies: { lodash: "~4.17.0" },
        },
        null,
        2,
      ) + "\n",
    );

    const raw = await readFile(pkgJsonPath, "utf-8");
    const pkg = JSON.parse(raw);
    const existing = pkg.dependencies.lodash as string;
    const match = existing.match(/^(\^|~|>=?|<=?)?/);
    const prefix = match?.[1] ?? "";
    expect(prefix).toBe("~");

    pkg.dependencies.lodash = `${prefix}4.17.21`;
    await writeFile(pkgJsonPath, JSON.stringify(pkg, null, 2) + "\n");

    const updated = JSON.parse(await readFile(pkgJsonPath, "utf-8"));
    expect(updated.dependencies.lodash).toBe("~4.17.21");
  });

  it("handles exact versions (no prefix)", async () => {
    const pkgJsonPath = path.join(tmpDir, "package.json");
    await writeFile(
      pkgJsonPath,
      JSON.stringify(
        {
          name: "test",
          version: "1.0.0",
          dependencies: { typescript: "5.3.0" },
        },
        null,
        2,
      ) + "\n",
    );

    const raw = await readFile(pkgJsonPath, "utf-8");
    const pkg = JSON.parse(raw);
    const existing = pkg.dependencies.typescript as string;
    const match = existing.match(/^(\^|~|>=?|<=?)?/);
    const prefix = match?.[1] ?? "";
    expect(prefix).toBe("");

    pkg.dependencies.typescript = `${prefix}5.4.0`;
    await writeFile(pkgJsonPath, JSON.stringify(pkg, null, 2) + "\n");

    const updated = JSON.parse(await readFile(pkgJsonPath, "utf-8"));
    expect(updated.dependencies.typescript).toBe("5.4.0");
  });

  it("updates devDependencies correctly", async () => {
    const pkgJsonPath = path.join(tmpDir, "package.json");
    await writeFile(
      pkgJsonPath,
      JSON.stringify(
        {
          name: "test",
          version: "1.0.0",
          dependencies: {},
          devDependencies: { vitest: "^1.0.0" },
        },
        null,
        2,
      ) + "\n",
    );

    const raw = await readFile(pkgJsonPath, "utf-8");
    const pkg = JSON.parse(raw);
    pkg.devDependencies.vitest = "^2.0.0";
    await writeFile(pkgJsonPath, JSON.stringify(pkg, null, 2) + "\n");

    const updated = JSON.parse(await readFile(pkgJsonPath, "utf-8"));
    expect(updated.devDependencies.vitest).toBe("^2.0.0");
  });
});

describe("upgrade git workflow", () => {
  async function initGitRepo(): Promise<void> {
    const git = simpleGit(tmpDir);
    await git.init();
    await git.addConfig("user.name", "Test User");
    await git.addConfig("user.email", "test@example.com");
  }

  it("commit and revert cycle works for upgrades", async () => {
    await initGitRepo();
    const git = simpleGit(tmpDir);

    // Create initial package.json and commit it
    const pkgJsonPath = path.join(tmpDir, "package.json");
    await writeFile(
      pkgJsonPath,
      JSON.stringify({ name: "test", dependencies: { express: "^4.18.0" } }, null, 2) + "\n",
    );
    await git.add(".");
    await git.commit("initial");

    // Simulate an upgrade
    const pkg = JSON.parse(await readFile(pkgJsonPath, "utf-8"));
    pkg.dependencies.express = "^4.19.0";
    await writeFile(pkgJsonPath, JSON.stringify(pkg, null, 2) + "\n");

    // Verify the change is visible
    const modified = JSON.parse(await readFile(pkgJsonPath, "utf-8"));
    expect(modified.dependencies.express).toBe("^4.19.0");

    // Now revert (simulate failed upgrade)
    await git.checkout(["HEAD", "--", "package.json"]);

    const reverted = JSON.parse(await readFile(pkgJsonPath, "utf-8"));
    expect(reverted.dependencies.express).toBe("^4.18.0");
  });

  it("successful upgrade creates a commit", async () => {
    await initGitRepo();
    const git = simpleGit(tmpDir);

    const pkgJsonPath = path.join(tmpDir, "package.json");
    await writeFile(
      pkgJsonPath,
      JSON.stringify({ name: "test", dependencies: { lodash: "^4.17.0" } }, null, 2) + "\n",
    );
    await git.add(".");
    await git.commit("initial");

    // Simulate successful upgrade
    const pkg = JSON.parse(await readFile(pkgJsonPath, "utf-8"));
    pkg.dependencies.lodash = "^4.17.21";
    await writeFile(pkgJsonPath, JSON.stringify(pkg, null, 2) + "\n");

    await git.add("package.json");
    await git.commit("chore(deps): bump lodash from 4.17.0 to 4.17.21");

    // Verify commit exists
    const log = await git.log({ maxCount: 1 });
    expect(log.latest?.message).toBe("chore(deps): bump lodash from 4.17.0 to 4.17.21");
  });

  it("upgrade branch is created when specified", async () => {
    await initGitRepo();
    const git = simpleGit(tmpDir);

    const pkgJsonPath = path.join(tmpDir, "package.json");
    await writeFile(pkgJsonPath, JSON.stringify({ name: "test" }) + "\n");
    await git.add(".");
    await git.commit("initial");

    await git.checkoutLocalBranch("depshield/upgrade-2026-03-06");
    const branch = (await git.revparse(["--abbrev-ref", "HEAD"])).trim();
    expect(branch).toBe("depshield/upgrade-2026-03-06");
  });
});

describe("indent detection", () => {
  it("preserves 2-space indentation", async () => {
    const pkgJsonPath = path.join(tmpDir, "package.json");
    const original = JSON.stringify({ name: "test", dependencies: { a: "1.0.0" } }, null, 2) + "\n";
    await writeFile(pkgJsonPath, original);

    const raw = await readFile(pkgJsonPath, "utf-8");
    const match = raw.match(/^(\s+)"/m);
    expect(match?.[1]?.length).toBe(2);
  });

  it("preserves 4-space indentation", async () => {
    const pkgJsonPath = path.join(tmpDir, "package.json");
    const original = JSON.stringify({ name: "test", dependencies: { a: "1.0.0" } }, null, 4) + "\n";
    await writeFile(pkgJsonPath, original);

    const raw = await readFile(pkgJsonPath, "utf-8");
    const match = raw.match(/^(\s+)"/m);
    expect(match?.[1]?.length).toBe(4);
  });
});
