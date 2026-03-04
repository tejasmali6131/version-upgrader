#!/usr/bin/env node

import yargs from "yargs";
import { hideBin } from "yargs/helpers";
import path from "node:path";
import chalk from "chalk";
import { buildConfig } from "./config.js";
import { detectPackageManager } from "./detect-pm.js";
import { runBaseline, runSubProjectBaseline } from "./baseline.js";
import { discoverSubProjects } from "./workspace.js";
import { createLogger, setLogLevel } from "./logger.js";
import type { SubProjectBaselineResult } from "./types.js";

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
    .demandCommand(1, "You must specify a command. Run with --help to see options.")
    .strict()
    .help()
    .version("0.1.0")
    .parse();

  const command = argv._[0];

  if (command === "scan") {
    await runScanCommand(argv as unknown as ScanArgs);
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

  log.info("Running root baseline validation...");
  const baseline = await runBaseline(pm, config);

  printBaselineResult("Root", baseline.installOk, baseline.testsOk, baseline.installOutput.durationMs, baseline.testOutput?.durationMs, baseline.nodeVersion, baseline.detectedNodeVersion);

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

  const rootOk = baseline.installOk && baseline.testsOk;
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
    baseline: {
      installOk: baseline.installOk,
      testsOk: baseline.testsOk,
      installDurationMs: baseline.installOutput.durationMs,
      testDurationMs: baseline.testOutput?.durationMs ?? null,
      nodeVersion: baseline.nodeVersion,
      detectedNodeVersion: baseline.detectedNodeVersion ?? null,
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

// ─── Run ──────────────────────────────────────────────────────

main().catch((err) => {
  log.error("Fatal error", { error: String(err) });
  process.exit(1);
});
