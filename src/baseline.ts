import { readFile } from "node:fs/promises";
import path from "node:path";
import { execaCommand, type Result } from "execa";
import { createLogger } from "./logger.js";
import type { BaselineResult, CommandResult, DepshieldConfig, PackageManager, SubProject, SubProjectBaselineResult } from "./types.js";

const log = createLogger("baseline");

/**
 * Run baseline validation on the target repo:
 *   1. Detect expected Node version from .nvmrc or engines.node
 *   2. Run install
 *   3. Run tests
 *
 * If either install or tests fail, the result signals failure
 * so the caller can abort before attempting upgrades (FR2).
 */
export async function runBaseline(
  pm: PackageManager,
  config: DepshieldConfig,
): Promise<BaselineResult> {
  const repoPath = config.repoPath;
  const nodeVersion = process.version;
  const detectedNodeVersion = await detectNodeVersion(repoPath);

  if (detectedNodeVersion) {
    log.info("Expected Node version detected", { detected: detectedNodeVersion, running: nodeVersion });
  }

  // --- Step 1: Install ---
  const installCmd = config.installCommand ?? getInstallCommand(pm);
  log.info("Running baseline install", { command: installCmd });
  const installOutput = await runCommand(installCmd, repoPath, config.installTimeout);

  if (installOutput.exitCode !== 0) {
    log.error("Baseline install failed", {
      exitCode: installOutput.exitCode,
      stderr: truncate(installOutput.stderr, 500),
    });
    return {
      installOk: false,
      testsOk: false,
      installOutput,
      nodeVersion,
      detectedNodeVersion,
    };
  }
  log.info("Baseline install succeeded", { durationMs: installOutput.durationMs });

  // --- Step 2: Tests ---
  const testCmd = config.testCommand ?? await detectTestCommand(repoPath, pm);
  if (!testCmd) {
    log.warn("No test command found — skipping baseline tests");
    return {
      installOk: true,
      testsOk: true, // vacuously true — no tests to fail
      installOutput,
      nodeVersion,
      detectedNodeVersion,
    };
  }

  log.info("Running baseline tests", { command: testCmd });
  const testOutput = await runCommand(testCmd, repoPath, config.testTimeout);

  if (testOutput.exitCode !== 0) {
    log.error("Baseline tests failed", {
      exitCode: testOutput.exitCode,
      stderr: truncate(testOutput.stderr, 500),
    });
    return {
      installOk: true,
      testsOk: false,
      installOutput,
      testOutput,
      nodeVersion,
      detectedNodeVersion,
    };
  }

  log.info("Baseline tests passed", { durationMs: testOutput.durationMs });
  return {
    installOk: true,
    testsOk: true,
    installOutput,
    testOutput,
    nodeVersion,
    detectedNodeVersion,
  };
}

// ─── Sub-Project Baseline ─────────────────────────────────────

/**
 * Run baseline validation on a single sub-project.
 * Uses the sub-project's own package manager and directory.
 */
export async function runSubProjectBaseline(
  subProject: SubProject,
  config: DepshieldConfig,
): Promise<SubProjectBaselineResult> {
  log.info(`Running baseline for sub-project: ${subProject.relativePath}`, {
    path: subProject.path,
    pm: subProject.pm,
    hasTests: subProject.hasTests,
  });

  const targetPath = subProject.path;
  const pm = subProject.pm;
  const nodeVersion = process.version;
  const detectedNodeVersion = await detectNodeVersion(targetPath);

  // Install
  const installCmd = getInstallCommand(pm);
  log.info(`[${subProject.relativePath}] Running install`, { command: installCmd });
  const installOutput = await runCommand(installCmd, targetPath, config.installTimeout);

  if (installOutput.exitCode !== 0) {
    log.error(`[${subProject.relativePath}] Install failed`, {
      exitCode: installOutput.exitCode,
      stderr: truncate(installOutput.stderr, 500),
    });
    return {
      subProject,
      baseline: {
        installOk: false,
        testsOk: false,
        installOutput,
        nodeVersion,
        detectedNodeVersion,
      },
    };
  }
  log.info(`[${subProject.relativePath}] Install succeeded`, { durationMs: installOutput.durationMs });

  // Tests
  if (!subProject.hasTests) {
    log.warn(`[${subProject.relativePath}] No test command — skipping tests`);
    return {
      subProject,
      baseline: {
        installOk: true,
        testsOk: true,
        installOutput,
        nodeVersion,
        detectedNodeVersion,
      },
    };
  }

  const testCmd = await detectTestCommand(targetPath, pm);
  if (!testCmd) {
    log.warn(`[${subProject.relativePath}] Could not determine test command`);
    return {
      subProject,
      baseline: {
        installOk: true,
        testsOk: true,
        installOutput,
        nodeVersion,
        detectedNodeVersion,
      },
    };
  }

  log.info(`[${subProject.relativePath}] Running tests`, { command: testCmd });
  const testOutput = await runCommand(testCmd, targetPath, config.testTimeout);

  if (testOutput.exitCode !== 0) {
    log.error(`[${subProject.relativePath}] Tests failed`, {
      exitCode: testOutput.exitCode,
      stderr: truncate(testOutput.stderr, 500),
    });
    return {
      subProject,
      baseline: {
        installOk: true,
        testsOk: false,
        installOutput,
        testOutput,
        nodeVersion,
        detectedNodeVersion,
      },
    };
  }

  log.info(`[${subProject.relativePath}] Tests passed`, { durationMs: testOutput.durationMs });
  return {
    subProject,
    baseline: {
      installOk: true,
      testsOk: true,
      installOutput,
      testOutput,
      nodeVersion,
      detectedNodeVersion,
    },
  };
}

// ─── Helpers ──────────────────────────────────────────────────

export function getInstallCommand(pm: PackageManager): string {
  switch (pm) {
    case "pnpm":
      return "pnpm install --frozen-lockfile";
    case "npm":
      return "npm ci";
  }
}

/**
 * Detect the test command from package.json scripts.
 * Looks for `test` script; falls back to common patterns.
 */
export async function detectTestCommand(repoPath: string, pm: PackageManager): Promise<string | null> {
  try {
    const raw = await readFile(path.join(repoPath, "package.json"), "utf-8");
    const pkg = JSON.parse(raw) as { scripts?: Record<string, string> };

    if (pkg.scripts?.test && pkg.scripts.test !== 'echo "Error: no test specified" && exit 1') {
      const runner = pm === "pnpm" ? "pnpm" : "npm";
      return `${runner} test`;
    }
  } catch {
    // no package.json or can't parse
  }
  return null;
}

/**
 * Read the expected Node version from .nvmrc or package.json#engines.node.
 */
async function detectNodeVersion(repoPath: string): Promise<string | undefined> {
  // Try .nvmrc first
  try {
    const nvmrc = await readFile(path.join(repoPath, ".nvmrc"), "utf-8");
    const version = nvmrc.trim();
    if (version) return version;
  } catch {
    // no .nvmrc
  }

  // Try engines.node in package.json
  try {
    const raw = await readFile(path.join(repoPath, "package.json"), "utf-8");
    const pkg = JSON.parse(raw) as { engines?: { node?: string } };
    if (pkg.engines?.node) return pkg.engines.node;
  } catch {
    // can't read
  }

  return undefined;
}

/**
 * Execute a shell command and return structured output.
 * Extends the current process.env with CI=true and FORCE_COLOR=0.
 *
 * CI=true is critical — it tells tools like react-scripts, jest,
 * and other common Node.js tooling to run in non-interactive mode
 * (e.g., react-scripts test will run once and exit instead of
 * entering watch mode).
 */
export async function runCommand(
  command: string,
  cwd: string,
  timeoutMs: number,
): Promise<CommandResult> {
  const start = Date.now();
  let result: Result;

  try {
    result = await execaCommand(command, {
      cwd,
      timeout: timeoutMs,
      reject: false,      // don't throw on non-zero exit
      all: true,           // merge stdout + stderr into `all`
      env: {
        ...process.env,    // inherit full environment (PATH, etc.)
        CI: "true",        // non-interactive mode for CI tools
        FORCE_COLOR: "0",  // clean output for log parsing
      },
    });
  } catch (err) {
    // Timeout or other system-level error
    return {
      stdout: "",
      stderr: String(err),
      exitCode: 1,
      durationMs: Date.now() - start,
    };
  }

  return {
    stdout: String(result.stdout ?? ""),
    stderr: String(result.stderr ?? ""),
    exitCode: result.exitCode ?? 1,
    durationMs: Date.now() - start,
  };
}

export function truncate(str: string, maxLen: number): string {
  if (str.length <= maxLen) return str;
  return str.slice(0, maxLen) + `... [truncated, ${str.length} chars total]`;
}
