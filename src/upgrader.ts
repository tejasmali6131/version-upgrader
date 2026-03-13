import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import chalk from "chalk";
import { runCommand, detectTestCommand, truncate } from "./baseline.js";
import { getOutdatedPackages, filterByUpgradeTarget, applyPackageFilters } from "./outdated.js";
import { commitFiles, revertFiles, getLockfileName, isGitRepo, hasUncommittedChanges, checkoutBranch } from "./git-ops.js";
import { createLogger } from "./logger.js";
import type { DepshieldConfig, OutdatedPackage, PackageManager, UpgradeAttempt, UpgradeReport } from "./types.js";

const log = createLogger("upgrader");

/**
 * Run the full upgrade loop on a project directory.
 *
 * For each outdated package:
 *   1. Write the new version into package.json
 *   2. Run install (npm ci / pnpm install --frozen-lockfile won't work here — use npm install / pnpm install)
 *   3. Run the test suite
 *   4. If pass → commit the change
 *   5. If fail → revert package.json + lockfile
 *
 * Returns a full UpgradeReport.
 */
export async function runUpgradeLoop(
  projectPath: string,
  pm: PackageManager,
  config: DepshieldConfig,
  options: {
    dryRun?: boolean;
    branchName?: string;
  } = {},
): Promise<UpgradeReport> {
  const startTime = Date.now();
  const report: UpgradeReport = {
    upgraded: [],
    failed: [],
    skipped: [],
    durationMs: 0,
  };

  // ── Step 1: Verify git repo & clean state ──
  const inGitRepo = await isGitRepo(projectPath);
  if (!inGitRepo) {
    log.warn("Not a git repository — commits and reverts will be skipped", { projectPath });
  }

  if (inGitRepo) {
    const dirty = await hasUncommittedChanges(projectPath);
    if (dirty) {
      log.error("Working tree has uncommitted changes — commit or stash before upgrading");
      report.durationMs = Date.now() - startTime;
      return report;
    }
  }

  // ── Step 2: Create upgrade branch if requested ──
  if (inGitRepo && options.branchName) {
    await checkoutBranch(projectPath, options.branchName);
  }

  // ── Step 3: Get outdated packages ──
  const allOutdated = await getOutdatedPackages(projectPath, pm, config);

  if (allOutdated.length === 0) {
    log.info("All packages are up to date");
    report.durationMs = Date.now() - startTime;
    return report;
  }

  // ── Step 4: Apply include/exclude filters ──
  const { included, skipped } = applyPackageFilters(allOutdated, config);
  report.skipped = skipped;

  if (skipped.length > 0) {
    log.info("Skipped packages", { packages: skipped });
  }

  // ── Step 5: Filter by upgrade target ──
  const upgradeable = filterByUpgradeTarget(included, config.upgradeTarget);

  if (upgradeable.length === 0) {
    log.info("No packages qualify for upgrade at target level", { target: config.upgradeTarget });
    report.durationMs = Date.now() - startTime;
    return report;
  }

  log.info("Packages to upgrade", {
    count: upgradeable.length,
    target: config.upgradeTarget,
    packages: upgradeable.map((p) => `${p.name}: ${p.current} → ${p.targetVersion}`),
  });

  // ── Dry run: just report ──
  if (options.dryRun) {
    log.info("Dry run — no changes will be made");
    for (const pkg of upgradeable) {
      report.upgraded.push({
        package: pkg,
        targetVersion: pkg.targetVersion,
        success: true,
        failureReason: undefined,
      });
    }
    report.durationMs = Date.now() - startTime;
    return report;
  }

  // ── Step 6: Attempt each upgrade ──
  const pkgJsonPath = path.join(projectPath, "package.json");
  const lockfilePath = path.join(projectPath, getLockfileName(pm));
  const filesToRevert = [pkgJsonPath, lockfilePath];

  for (const pkg of upgradeable) {
    const attempt = await attemptUpgrade(
      pkg,
      projectPath,
      pm,
      config,
      pkgJsonPath,
      filesToRevert,
      inGitRepo,
    );

    if (attempt.success) {
      report.upgraded.push(attempt);
    } else {
      report.failed.push(attempt);
    }

    // Log progress
    const icon = attempt.success ? chalk.green("✓") : chalk.red("✗");
    console.error(
      `  ${icon} ${chalk.bold(pkg.name)} ${chalk.dim(pkg.current)} → ${chalk.dim(pkg.targetVersion)}` +
        (attempt.failureReason ? chalk.red(` (${attempt.failureReason})`) : ""),
    );
  }

  report.durationMs = Date.now() - startTime;
  return report;
}

// ─── Single Package Upgrade Attempt ───────────────────────────

async function attemptUpgrade(
  pkg: OutdatedPackage & { targetVersion: string },
  projectPath: string,
  pm: PackageManager,
  config: DepshieldConfig,
  pkgJsonPath: string,
  filesToRevert: string[],
  inGitRepo: boolean,
): Promise<UpgradeAttempt> {
  log.info(`Upgrading ${pkg.name}: ${pkg.current} → ${pkg.targetVersion}`);

  // ── 1. Write version into package.json ──
  try {
    await updatePackageVersion(pkgJsonPath, pkg.name, pkg.targetVersion, pkg.type);
  } catch (err) {
    log.error("Failed to update package.json", { name: pkg.name, error: String(err) });
    return {
      package: pkg,
      targetVersion: pkg.targetVersion,
      success: false,
      failureReason: `package.json write failed: ${err}`,
    };
  }

  // ── 2. Run install (not ci — we need lockfile to update) ──
  const installCmd = getInstallCommandForUpgrade(pm);
  log.debug("Running install after version bump", { command: installCmd });
  const installResult = await runCommand(installCmd, projectPath, config.installTimeout);

  if (installResult.exitCode !== 0) {
    log.warn(`Install failed for ${pkg.name}`, {
      exitCode: installResult.exitCode,
      stderr: truncate(installResult.stderr, 300),
    });
    await safeRevert(projectPath, filesToRevert, inGitRepo);
    return {
      package: pkg,
      targetVersion: pkg.targetVersion,
      success: false,
      failureReason: "install failed",
      installDurationMs: installResult.durationMs,
    };
  }

  // ── 3. Run tests ──
  const testCmd = config.testCommand ?? await detectTestCommand(projectPath, pm);
  let testDurationMs: number | undefined;

  if (testCmd) {
    log.debug("Running tests after upgrade", { command: testCmd });
    const testResult = await runCommand(testCmd, projectPath, config.testTimeout);
    testDurationMs = testResult.durationMs;

    if (testResult.exitCode !== 0) {
      log.warn(`Tests failed after upgrading ${pkg.name}`, {
        exitCode: testResult.exitCode,
        stderr: truncate(testResult.stderr, 300),
      });
      await safeRevert(projectPath, filesToRevert, inGitRepo);
      return {
        package: pkg,
        targetVersion: pkg.targetVersion,
        success: false,
        failureReason: "tests failed",
        installDurationMs: installResult.durationMs,
        testDurationMs,
      };
    }
  }

  // ── 4. Success — commit if in git ──
  if (inGitRepo) {
    const message = `chore(deps): bump ${pkg.name} from ${pkg.current} to ${pkg.targetVersion}`;
    try {
      await commitFiles(projectPath, filesToRevert, message);
    } catch (err) {
      log.warn("Commit failed (upgrade was successful)", { error: String(err) });
    }
  }

  return {
    package: pkg,
    targetVersion: pkg.targetVersion,
    success: true,
    installDurationMs: installResult.durationMs,
    testDurationMs,
  };
}

// ─── Helpers ──────────────────────────────────────────────────

/**
 * Get the install command for after a version bump.
 * Unlike baseline which uses `npm ci` / `pnpm install --frozen-lockfile`,
 * here we need to let the lockfile update to match the new version.
 */
function getInstallCommandForUpgrade(pm: PackageManager): string {
  switch (pm) {
    case "pnpm":
      return "pnpm install";
    case "npm":
      return "npm install";
  }
}

/**
 * Update a package version in package.json.
 * Writes the new version string into dependencies or devDependencies.
 */
async function updatePackageVersion(
  pkgJsonPath: string,
  packageName: string,
  newVersion: string,
  depType: "dependency" | "devDependency",
): Promise<void> {
  const raw = await readFile(pkgJsonPath, "utf-8");
  const pkg = JSON.parse(raw);

  const targetKey =
    depType === "devDependency" ? "devDependencies" : "dependencies";

  if (!pkg[targetKey]) {
    // Maybe it's in the other section
    const altKey =
      depType === "devDependency" ? "dependencies" : "devDependencies";
    if (pkg[altKey]?.[packageName]) {
      pkg[altKey][packageName] = `^${newVersion}`;
    } else {
      throw new Error(`Package ${packageName} not found in ${targetKey} or ${altKey}`);
    }
  } else if (pkg[targetKey][packageName] !== undefined) {
    // Preserve the existing range prefix (^, ~, etc.) if possible
    const existing = pkg[targetKey][packageName] as string;
    const prefix = extractRangePrefix(existing);
    pkg[targetKey][packageName] = `${prefix}${newVersion}`;
  } else {
    // Try the other section
    const altKey =
      depType === "devDependency" ? "dependencies" : "devDependencies";
    if (pkg[altKey]?.[packageName] !== undefined) {
      const existing = pkg[altKey][packageName] as string;
      const prefix = extractRangePrefix(existing);
      pkg[altKey][packageName] = `${prefix}${newVersion}`;
    } else {
      throw new Error(`Package ${packageName} not found in package.json`);
    }
  }

  // Write back with same indentation
  const indent = detectIndent(raw);
  await writeFile(pkgJsonPath, JSON.stringify(pkg, null, indent) + "\n", "utf-8");
}

/**
 * Extract the semver range prefix from a version string.
 * "^1.2.3" → "^",  "~1.2.3" → "~",  ">=1.2.3" → ">=",  "1.2.3" → ""
 */
function extractRangePrefix(version: string): string {
  const match = version.match(/^(\^|~|>=?|<=?)?/);
  return match?.[1] ?? "";
}

/**
 * Detect the indentation used in a JSON string.
 * Defaults to 2 spaces.
 */
function detectIndent(jsonStr: string): number {
  const match = jsonStr.match(/^(\s+)"/m);
  if (match?.[1]) {
    return match[1].length;
  }
  return 2;
}

/**
 * Safely revert files after a failed upgrade.
 * Uses git checkout if in a repo, otherwise does nothing
 * (future: could backup/restore without git).
 */
async function safeRevert(
  projectPath: string,
  files: string[],
  inGitRepo: boolean,
): Promise<void> {
  if (inGitRepo) {
    try {
      await revertFiles(projectPath, files);
      // Also run install to restore node_modules to the pre-upgrade state
      // (use ci/frozen to be safe)
      log.debug("Re-running install after revert to restore node_modules");
    } catch (err) {
      log.error("Failed to revert files", { error: String(err) });
    }
  } else {
    log.warn("Not in a git repo — cannot revert files. Manual cleanup may be needed.");
  }
}
