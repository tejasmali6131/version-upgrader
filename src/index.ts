#!/usr/bin/env node

import yargs from "yargs";
import { hideBin } from "yargs/helpers";
import path from "node:path";
import chalk from "chalk";
import { buildConfig } from "./config.js";
import { detectPackageManager } from "./detect-pm.js";
import { runBaseline, runSubProjectBaseline } from "./baseline.js";
import { discoverSubProjects } from "./workspace.js";
import { runUpgradeLoop } from "./upgrader.js";
import { createLogger, setLogLevel } from "./logger.js";
import { access } from "node:fs/promises";
import type { DepshieldConfig, SubProjectBaselineResult, UpgradeAttempt, UpgradeReport } from "./types.js";

const log = createLogger("cli");

const banner = `
${chalk.bold.cyan("depshield")} ${chalk.dim("v0.1.0")}
${chalk.dim("Agentic dependency upgrade bot for Node.js")}
`;

async function main() {
  const argv = await yargs(hideBin(process.argv))
    .scriptName("depshield")
    .usage("$0 <command> [options]")
    .command("scan", "Scan the target repo and run baseline validation", (y) =>
      y
        .option("repo", {
          alias: "r",
          type: "string",
          description: "Path to the target repository",
          default: ".",
        })
        .option("verbose", {
          alias: "v",
          type: "boolean",
          description: "Enable debug logging",
          default: false,
        })
        .option("package-manager", {
          type: "string",
          choices: ["npm", "pnpm"] as const,
          description: "Override auto-detected package manager",
        })
        .option("test-command", {
          type: "string",
          description: "Override the test command",
        })
        .option("install-command", {
          type: "string",
          description: "Override the install command",
        }),
    )
    .command("upgrade", "Find outdated packages and upgrade them one by one", (y) =>
      y
        .option("repo", {
          alias: "r",
          type: "string",
          description: "Path to the target repository",
          default: ".",
        })
        .option("verbose", {
          alias: "v",
          type: "boolean",
          description: "Enable debug logging",
          default: false,
        })
        .option("package-manager", {
          type: "string",
          choices: ["npm", "pnpm"] as const,
          description: "Override auto-detected package manager",
        })
        .option("test-command", {
          type: "string",
          description: "Override the test command",
        })
        .option("install-command", {
          type: "string",
          description: "Override the install command",
        })
        .option("target", {
          alias: "t",
          type: "string",
          choices: ["patch", "minor", "major", "latest"] as const,
          description: "Semver upgrade policy",
        })
        .option("dry-run", {
          type: "boolean",
          description: "Preview upgrades without making changes",
          default: false,
        })
        .option("branch", {
          alias: "b",
          type: "string",
          description: "Create and work on a named branch",
        })
        .option("exclude", {
          type: "array",
          string: true,
          description: "Packages to exclude from upgrade",
          default: [],
        })
        .option("include", {
          type: "array",
          string: true,
          description: "Only upgrade these packages (empty = all)",
          default: [],
        }),
    )
    .demandCommand(1, "You must specify a command. Run with --help to see options.")
    .strict()
    .help()
    .version("0.1.0")
    .parse();

  const command = argv._[0];

  if (command === "scan") {
    await runScanCommand(argv as unknown as ScanArgs);
  } else if (command === "upgrade") {
    await runUpgradeCommand(argv as unknown as UpgradeArgs);
  }
}

// ─── Scan Command ─────────────────────────────────────────────

interface ScanArgs {
  repo: string;
  verbose: boolean;
  packageManager?: "npm" | "pnpm";
  testCommand?: string;
  installCommand?: string;
}

async function runScanCommand(args: ScanArgs) {
  console.error(banner);

  if (args.verbose) {
    setLogLevel("debug");
  }

  const repoPath = path.resolve(args.repo);
  log.info("Target repository", { path: repoPath });

  // Build validated config
  const config = buildConfig({
    repoPath,
    verbose: args.verbose,
    packageManager: args.packageManager,
    testCommand: args.testCommand,
    installCommand: args.installCommand,
  });

  // ── Step 1: Root-level detection & baseline ──

  log.info("Detecting package manager...");
  const detection = await detectPackageManager(repoPath);
  const pm = config.packageManager ?? detection.pm;

  console.error(
    chalk.green("✓") +
      ` Root package manager: ${chalk.bold(pm)} (source: ${detection.source})`,
  );

  // Check if root has a lockfile — if not, it's a monorepo wrapper
  const rootHasLockfile = await hasLockfile(repoPath);
  let baseline;
  let rootIsWrapper = false;

  if (rootHasLockfile) {
    log.info("Running root baseline validation...");
    baseline = await runBaseline(pm, config);
    printBaselineResult("Root", baseline.installOk, baseline.testsOk, baseline.installOutput.durationMs, baseline.testOutput?.durationMs, baseline.nodeVersion, baseline.detectedNodeVersion);
  } else {
    rootIsWrapper = true;
    console.error(chalk.yellow("⚠") + chalk.dim(" Root has no lockfile — treating as monorepo wrapper, skipping root baseline."));
  }

  // ── Step 2: Discover sub-projects ──

  console.error("");
  log.info("Discovering sub-projects...");
  const subProjects = await discoverSubProjects(repoPath);

  if (subProjects.length === 0) {
    console.error(chalk.dim("  No sub-projects found."));
  } else {
    console.error(
      chalk.bold(`  Found ${subProjects.length} sub-project(s):`),
    );
    for (const sp of subProjects) {
      const testBadge = sp.hasTests ? chalk.green("tests") : chalk.dim("no tests");
      console.error(
        `    ${chalk.cyan(sp.relativePath)} — ${sp.pm} · ${sp.depCount} deps · ${testBadge}`,
      );
    }
  }

  // ── Step 3: Run baseline on each sub-project ──

  const subResults: SubProjectBaselineResult[] = [];

  if (subProjects.length > 0) {
    console.error("");
    console.error(chalk.bold("Sub-project baselines:"));

    for (const sp of subProjects) {
      const result = await runSubProjectBaseline(sp, config);
      subResults.push(result);

      const b = result.baseline;
      const label = sp.relativePath;
      const installIcon = b.installOk ? chalk.green("✓") : chalk.red("✗");
      const testIcon = b.testsOk
        ? (sp.hasTests ? chalk.green("✓") : chalk.dim("—"))
        : chalk.red("✗");

      console.error(
        `  ${chalk.cyan(label)}: install ${installIcon}` +
          chalk.dim(` (${b.installOutput.durationMs}ms)`) +
          ` · tests ${testIcon}` +
          (b.testOutput ? chalk.dim(` (${b.testOutput.durationMs}ms)`) : ""),
      );
    }
  }

  // ── Step 4: Summary ──

  console.error("");

  const rootOk = rootIsWrapper || (baseline!.installOk && baseline!.testsOk);
  const allSubsOk = subResults.every((r) => r.baseline.installOk && r.baseline.testsOk);
  const failedSubs = subResults.filter((r) => !r.baseline.installOk || !r.baseline.testsOk);

  if (!rootOk) {
    log.error("Root baseline validation failed — aborting.");
    process.exit(1);
  }

  if (failedSubs.length > 0) {
    console.error(chalk.yellow.bold(`⚠ ${failedSubs.length} sub-project(s) have failing baselines:`));
    for (const f of failedSubs) {
      const b = f.baseline;
      const reasons: string[] = [];
      if (!b.installOk) reasons.push("install failed");
      if (!b.testsOk) reasons.push("tests failed");
      console.error(chalk.yellow(`  • ${f.subProject.relativePath}: ${reasons.join(", ")}`));
    }
    console.error("");
  }

  if (rootOk && allSubsOk) {
    console.error(chalk.green.bold("✓ All baselines passed — repo is ready for upgrades."));
  } else if (rootOk) {
    console.error(chalk.yellow.bold("⚠ Root passed but some sub-projects failed. Review before upgrading."));
  }

  // ── JSON Report (stdout) ──

  const report = {
    timestamp: new Date().toISOString(),
    repoPath,
    packageManager: pm,
    detectionSource: detection.source,
    rootIsWrapper,
    baseline: rootIsWrapper
      ? { installOk: true, testsOk: true, skipped: true }
      : {
          installOk: baseline!.installOk,
          testsOk: baseline!.testsOk,
          installDurationMs: baseline!.installOutput.durationMs,
          testDurationMs: baseline!.testOutput?.durationMs ?? null,
          nodeVersion: baseline!.nodeVersion,
          detectedNodeVersion: baseline!.detectedNodeVersion ?? null,
        },
    subProjects: subResults.map((r) => ({
      relativePath: r.subProject.relativePath,
      name: r.subProject.name ?? null,
      packageManager: r.subProject.pm,
      depCount: r.subProject.depCount,
      hasTests: r.subProject.hasTests,
      baseline: {
        installOk: r.baseline.installOk,
        testsOk: r.baseline.testsOk,
        installDurationMs: r.baseline.installOutput.durationMs,
        testDurationMs: r.baseline.testOutput?.durationMs ?? null,
      },
    })),
  };

  console.log(JSON.stringify(report, null, 2));
}

// ─── Upgrade Command ──────────────────────────────────────────

interface UpgradeArgs {
  repo: string;
  verbose: boolean;
  packageManager?: "npm" | "pnpm";
  testCommand?: string;
  installCommand?: string;
  target?: "patch" | "minor" | "major" | "latest";
  dryRun: boolean;
  branch?: string;
  exclude: string[];
  include: string[];
}

async function runUpgradeCommand(args: UpgradeArgs) {
  console.error(banner);

  if (args.verbose) {
    setLogLevel("debug");
  }

  const repoPath = path.resolve(args.repo);
  log.info("Target repository", { path: repoPath });

  // Build validated config with upgrade-specific overrides
  const config = buildConfig({
    repoPath,
    verbose: args.verbose,
    packageManager: args.packageManager,
    testCommand: args.testCommand,
    installCommand: args.installCommand,
    upgradeTarget: args.target,
    excludePackages: args.exclude.length > 0 ? args.exclude : undefined,
    includePackages: args.include.length > 0 ? args.include : undefined,
  });

  // ── Step 1: Detect package manager & check for monorepo wrapper ──

  log.info("Detecting package manager...");
  const detection = await detectPackageManager(repoPath);
  const pm = config.packageManager ?? detection.pm;

  console.error(
    chalk.green("✓") +
      ` Package manager: ${chalk.bold(pm)} (source: ${detection.source})`,
  );

  const rootHasLockfile = await hasLockfile(repoPath);

  if (rootHasLockfile) {
    // ── Single project (or root is installable) ──
    await runSingleProjectUpgrade(repoPath, pm, config, args);
  } else {
    // ── Monorepo wrapper — discover and upgrade each sub-project ──
    console.error(chalk.yellow("⚠") + chalk.dim(" Root has no lockfile — treating as monorepo wrapper."));
    console.error("");

    log.info("Discovering sub-projects...");
    const subProjects = await discoverSubProjects(repoPath);

    if (subProjects.length === 0) {
      console.error(chalk.dim("  No sub-projects found. Nothing to upgrade."));
      console.log(JSON.stringify({ timestamp: new Date().toISOString(), repoPath, subProjects: [] }, null, 2));
      return;
    }

    console.error(chalk.bold(`  Found ${subProjects.length} sub-project(s):`));
    for (const sp of subProjects) {
      const testBadge = sp.hasTests ? chalk.green("tests") : chalk.dim("no tests");
      console.error(
        `    ${chalk.cyan(sp.relativePath)} — ${sp.pm} · ${sp.depCount} deps · ${testBadge}`,
      );
    }
    console.error("");

    if (args.dryRun) {
      console.error(chalk.yellow.bold("DRY RUN — no changes will be made."));
      console.error("");
    }

    const allSubReports: Array<{
      relativePath: string;
      pm: string;
      report: UpgradeReport;
      baselineFailed: boolean;
    }> = [];

    for (const sp of subProjects) {
      const spPath = path.join(repoPath, sp.relativePath);
      console.error(chalk.bold.cyan(`\n── ${sp.relativePath} ──`));

      // Build a sub-project-scoped config
      const spConfig = buildConfig({
        repoPath: spPath,
        verbose: args.verbose,
        packageManager: sp.pm as "npm" | "pnpm",
        testCommand: args.testCommand,
        installCommand: args.installCommand,
        upgradeTarget: args.target,
        excludePackages: args.exclude.length > 0 ? args.exclude : undefined,
        includePackages: args.include.length > 0 ? args.include : undefined,
      });

      // Run baseline for this sub-project
      log.info(`Running baseline for ${sp.relativePath}...`);
      const baseline = await runBaseline(sp.pm as "npm" | "pnpm", spConfig);

      if (!baseline.installOk || !baseline.testsOk) {
        console.error(chalk.red(`  ✗ Baseline failed for ${sp.relativePath} — skipping upgrades.`));
        if (!baseline.installOk) console.error(chalk.red("    Install failed."));
        if (!baseline.testsOk) console.error(chalk.red("    Tests failed."));
        allSubReports.push({
          relativePath: sp.relativePath,
          pm: sp.pm,
          report: { upgraded: [], failed: [], skipped: [], durationMs: 0 },
          baselineFailed: true,
        });
        continue;
      }

      console.error(chalk.green("  ✓") + ` Baseline passed for ${sp.relativePath}`);

      // Run upgrade loop on this sub-project
      const report = await runUpgradeLoop(spPath, sp.pm as "npm" | "pnpm", spConfig, {
        dryRun: args.dryRun,
        branchName: args.branch,
      });

      allSubReports.push({
        relativePath: sp.relativePath,
        pm: sp.pm,
        report,
        baselineFailed: false,
      });

      // Print per-sub-project summary
      console.error("");
      printUpgradeSummary(report, args.dryRun);
    }

    // ── Aggregate JSON Report (stdout) ──

    const jsonReport = {
      timestamp: new Date().toISOString(),
      repoPath,
      rootIsWrapper: true,
      upgradeTarget: config.upgradeTarget,
      dryRun: args.dryRun,
      subProjects: allSubReports.map((sr) => ({
        relativePath: sr.relativePath,
        packageManager: sr.pm,
        baselineFailed: sr.baselineFailed,
        upgraded: sr.report.upgraded.map(formatAttempt),
        failed: sr.report.failed.map(formatAttempt),
        skipped: sr.report.skipped,
        durationMs: sr.report.durationMs,
      })),
    };

    console.log(JSON.stringify(jsonReport, null, 2));
  }
}

/**
 * Run upgrade on a single (non-wrapper) project.
 */
async function runSingleProjectUpgrade(
  repoPath: string,
  pm: "npm" | "pnpm",
  config: DepshieldConfig,
  args: UpgradeArgs,
) {
  log.info("Running baseline validation before upgrade...");
  const baseline = await runBaseline(pm, config);

  if (!baseline.installOk || !baseline.testsOk) {
    console.error(chalk.red.bold("✗ Baseline validation failed — cannot proceed with upgrades."));
    if (!baseline.installOk) {
      console.error(chalk.red("  Install failed. Fix install issues first."));
    }
    if (!baseline.testsOk) {
      console.error(chalk.red("  Tests failed. Fix test failures first."));
    }
    process.exit(1);
  }

  console.error(chalk.green("✓") + " Baseline passed — repo is green.");
  console.error("");

  // ── Run the upgrade loop ──

  if (args.dryRun) {
    console.error(chalk.yellow.bold("DRY RUN — no changes will be made."));
    console.error("");
  }

  console.error(chalk.bold("Upgrade loop:"));
  const report = await runUpgradeLoop(repoPath, pm, config, {
    dryRun: args.dryRun,
    branchName: args.branch,
  });

  // ── Summary ──

  console.error("");
  printUpgradeSummary(report, args.dryRun);

  // ── JSON Report (stdout) ──

  const jsonReport = {
    timestamp: new Date().toISOString(),
    repoPath,
    packageManager: pm,
    upgradeTarget: config.upgradeTarget,
    dryRun: args.dryRun,
    upgraded: report.upgraded.map(formatAttempt),
    failed: report.failed.map(formatAttempt),
    skipped: report.skipped,
    durationMs: report.durationMs,
  };

  console.log(JSON.stringify(jsonReport, null, 2));
}

function formatAttempt(a: UpgradeAttempt) {
  return {
    name: a.package.name,
    from: a.package.current,
    to: a.targetVersion,
    type: a.package.type,
    success: a.success,
    failureReason: a.failureReason ?? null,
    installDurationMs: a.installDurationMs ?? null,
    testDurationMs: a.testDurationMs ?? null,
  };
}

function printUpgradeSummary(report: UpgradeReport, dryRun: boolean) {
  const label = dryRun ? "Dry Run Summary" : "Upgrade Summary";
  console.error(chalk.bold(label));
  console.error(chalk.dim("─".repeat(40)));

  if (report.upgraded.length > 0) {
    console.error(
      chalk.green(`  ✓ ${report.upgraded.length} package(s) ${dryRun ? "would be" : ""} upgraded`),
    );
    for (const a of report.upgraded) {
      console.error(
        chalk.dim(`    ${a.package.name}: ${a.package.current} → ${a.targetVersion}`),
      );
    }
  }

  if (report.failed.length > 0) {
    console.error(
      chalk.red(`  ✗ ${report.failed.length} package(s) failed (reverted)`),
    );
    for (const a of report.failed) {
      console.error(
        chalk.dim(`    ${a.package.name}: ${a.failureReason ?? "unknown"}`),
      );
    }
  }

  if (report.skipped.length > 0) {
    console.error(
      chalk.yellow(`  ○ ${report.skipped.length} package(s) skipped`),
    );
    for (const name of report.skipped) {
      console.error(chalk.dim(`    ${name}`));
    }
  }

  if (report.upgraded.length === 0 && report.failed.length === 0 && report.skipped.length === 0) {
    console.error(chalk.dim("  All packages are up to date."));
  }

  console.error(chalk.dim(`  Duration: ${(report.durationMs / 1000).toFixed(1)}s`));
}

function printBaselineResult(
  label: string,
  installOk: boolean,
  testsOk: boolean,
  installMs: number,
  testMs: number | undefined,
  nodeVersion: string,
  detectedNode: string | undefined,
) {
  console.error("");
  console.error(chalk.bold(`${label} Baseline:`));
  console.error(
    `  Install: ${installOk ? chalk.green("✓ passed") : chalk.red("✗ failed")}` +
      chalk.dim(` (${installMs}ms)`),
  );
  if (testMs !== undefined) {
    console.error(
      `  Tests:   ${testsOk ? chalk.green("✓ passed") : chalk.red("✗ failed")}` +
        chalk.dim(` (${testMs}ms)`),
    );
  } else {
    console.error(`  Tests:   ${chalk.dim("skipped (no test command)")}`);
  }
  console.error(
    `  Node:    ${nodeVersion}` +
      (detectedNode ? chalk.dim(` (expected: ${detectedNode})`) : ""),
  );
}

// ─── Helpers ──────────────────────────────────────────────────

/**
 * Check if a directory has a lockfile (package-lock.json or pnpm-lock.yaml).
 * Used to determine if a root directory is a real installable project
 * or just a monorepo wrapper.
 */
async function hasLockfile(dir: string): Promise<boolean> {
  for (const name of ["package-lock.json", "pnpm-lock.yaml"]) {
    try {
      await access(path.join(dir, name));
      return true;
    } catch {
      // continue
    }
  }
  return false;
}

// ─── Run ──────────────────────────────────────────────────────

main().catch((err) => {
  log.error("Fatal error", { error: String(err) });
  process.exit(1);
});
