import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { runBaseline } from "../src/baseline.js";
import type { DepshieldConfig } from "../src/types.js";

let tmpDir: string;

function makeConfig(overrides: Partial<DepshieldConfig> = {}): DepshieldConfig {
  return {
    repoPath: tmpDir,
    upgradeTarget: "minor",
    maxFixAttempts: 3,
    installTimeout: 30_000,
    testTimeout: 30_000,
    jobTimeout: 60_000,
    excludePackages: [],
    includePackages: [],
    verbose: false,
    ...overrides,
  };
}

beforeEach(async () => {
  tmpDir = path.join(os.tmpdir(), `depshield-baseline-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(tmpDir, { recursive: true });
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

describe("runBaseline", () => {
  it("reports install failure when no package.json exists", async () => {
    // Empty directory — `npm ci` will fail
    const result = await runBaseline("npm", makeConfig());

    expect(result.installOk).toBe(false);
    expect(result.testsOk).toBe(false);
    expect(result.nodeVersion).toMatch(/^v\d+/);
  });

  it("detects .nvmrc node version", async () => {
    await writeFile(path.join(tmpDir, ".nvmrc"), "22");
    await writeFile(
      path.join(tmpDir, "package.json"),
      JSON.stringify({ name: "test", version: "1.0.0" }),
    );

    // Install will fail (no lockfile), but we can still verify node version detection
    const result = await runBaseline("npm", makeConfig());

    expect(result.detectedNodeVersion).toBe("22");
  });

  it("detects engines.node version from package.json", async () => {
    await writeFile(
      path.join(tmpDir, "package.json"),
      JSON.stringify({
        name: "test",
        version: "1.0.0",
        engines: { node: ">=22.0.0" },
      }),
    );

    const result = await runBaseline("npm", makeConfig());

    expect(result.detectedNodeVersion).toBe(">=22.0.0");
  });

  it("skips tests when no test script is defined", async () => {
    // Create a minimal valid project with a lockfile so install succeeds
    await writeFile(
      path.join(tmpDir, "package.json"),
      JSON.stringify({ name: "test", version: "1.0.0" }),
    );

    // Use a custom install command that always succeeds
    const config = makeConfig({ installCommand: "echo install-ok" });
    const result = await runBaseline("npm", config);

    expect(result.installOk).toBe(true);
    expect(result.testsOk).toBe(true); // vacuously true
    expect(result.testOutput).toBeUndefined();
  });

  it("runs custom test command when provided", async () => {
    await writeFile(
      path.join(tmpDir, "package.json"),
      JSON.stringify({
        name: "test",
        version: "1.0.0",
        scripts: { test: "echo test-pass" },
      }),
    );

    const config = makeConfig({
      installCommand: "echo install-ok",
      testCommand: "echo custom-test-pass",
    });
    const result = await runBaseline("npm", config);

    expect(result.installOk).toBe(true);
    expect(result.testsOk).toBe(true);
    expect(result.testOutput?.stdout).toContain("custom-test-pass");
  });

  it("reports test failure correctly", async () => {
    await writeFile(
      path.join(tmpDir, "package.json"),
      JSON.stringify({
        name: "test",
        version: "1.0.0",
        scripts: { test: "exit 1" },
      }),
    );

    const config = makeConfig({
      installCommand: "echo install-ok",
      testCommand: "node -e process.exit(1)",
    });
    const result = await runBaseline("npm", config);

    expect(result.installOk).toBe(true);
    expect(result.testsOk).toBe(false);
    expect(result.testOutput?.exitCode).toBe(1);
  });
});
