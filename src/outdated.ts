import { readFile } from "node:fs/promises";
import path from "node:path";
import semver from "semver";
import { runCommand } from "./baseline.js";
import { createLogger } from "./logger.js";
import type { DepshieldConfig, OutdatedPackage, PackageManager } from "./types.js";

const log = createLogger("outdated");

/**
 * Raw shape returned by `npm outdated --json`.
 * Each key is a package name.
 */
interface NpmOutdatedEntry {
  current?: string;
  wanted?: string;
  latest?: string;
  type?: string;
  dependent?: string;
}

/**
 * Raw shape returned by `pnpm outdated --format json`.
 * Each key is a package name.
 */
interface PnpmOutdatedEntry {
  current?: string;
  wanted?: string;
  latest?: string;
  dependencyType?: string;
}

/**
 * Detect outdated packages in a project directory.
 *
 * Runs `npm outdated --json` or `pnpm outdated --format json`,
 * parses the output, and returns a list of OutdatedPackage objects
 * filtered by the config's upgradeTarget, include/exclude lists.
 */
export async function getOutdatedPackages(
  projectPath: string,
  pm: PackageManager,
  config: DepshieldConfig,
): Promise<OutdatedPackage[]> {
  log.info("Checking for outdated packages", { projectPath, pm });

  const cmd = pm === "pnpm"
    ? "pnpm outdated --format json"
    : "npm outdated --json";

  // npm outdated exits with code 1 when there are outdated packages — that's normal
  const result = await runCommand(cmd, projectPath, config.installTimeout);

  const raw = result.stdout.trim();
  if (!raw || raw === "{}") {
    log.info("No outdated packages found");
    return [];
  }

  let parsed: Record<string, NpmOutdatedEntry | PnpmOutdatedEntry>;
  try {
    parsed = JSON.parse(raw);
  } catch {
    log.warn("Could not parse outdated JSON output", {
      stdout: raw.slice(0, 300),
      stderr: result.stderr.slice(0, 300),
    });
    return [];
  }

  // Read package.json to determine dep types accurately
  const depTypes = await getDepTypes(projectPath);

  const packages: OutdatedPackage[] = [];

  for (const [name, entry] of Object.entries(parsed)) {
    const current = entry.current;
    const wanted = entry.wanted;
    const latest = entry.latest;

    if (!current || !latest) {
      log.debug("Skipping package with missing version info", { name, entry });
      continue;
    }

    // Determine dep type
    const type: "dependency" | "devDependency" =
      (entry as NpmOutdatedEntry).type === "devDependencies" ||
      (entry as PnpmOutdatedEntry).dependencyType === "devDependencies" ||
      depTypes.get(name) === "devDependency"
        ? "devDependency"
        : "dependency";

    packages.push({
      name,
      current,
      wanted: wanted ?? current,
      latest,
      type,
      projectPath,
    });
  }

  log.info("Found outdated packages", { count: packages.length });
  return packages;
}

/**
 * Filter outdated packages by the upgrade target policy.
 *
 * - "patch":  only upgrade if the change is a patch bump (1.2.3 → 1.2.5)
 * - "minor":  allow minor bumps (1.2.3 → 1.3.0)
 * - "major":  allow major bumps (1.2.3 → 2.0.0)
 * - "latest": upgrade to latest regardless of semver
 */
export function filterByUpgradeTarget(
  packages: OutdatedPackage[],
  upgradeTarget: DepshieldConfig["upgradeTarget"],
): Array<OutdatedPackage & { targetVersion: string }> {
  const result: Array<OutdatedPackage & { targetVersion: string }> = [];

  for (const pkg of packages) {
    const targetVersion = selectTargetVersion(pkg, upgradeTarget);
    if (!targetVersion || targetVersion === pkg.current) {
      log.debug("Skipping (no valid upgrade target)", {
        name: pkg.name,
        current: pkg.current,
        upgradeTarget,
      });
      continue;
    }

    result.push({ ...pkg, targetVersion });
  }

  // Sort: patch changes first, then minor, then major (safest first)
  result.sort((a, b) => {
    const diffA = semverDiffRank(a.current, a.targetVersion);
    const diffB = semverDiffRank(b.current, b.targetVersion);
    if (diffA !== diffB) return diffA - diffB;
    return a.name.localeCompare(b.name);
  });

  return result;
}

/**
 * Filter packages by include/exclude lists from config.
 */
export function applyPackageFilters(
  packages: OutdatedPackage[],
  config: DepshieldConfig,
): { included: OutdatedPackage[]; skipped: string[] } {
  const skipped: string[] = [];
  const included: OutdatedPackage[] = [];

  for (const pkg of packages) {
    // Check excludePackages
    if (config.excludePackages.length > 0 && config.excludePackages.includes(pkg.name)) {
      skipped.push(pkg.name);
      log.debug("Excluded by config", { name: pkg.name });
      continue;
    }

    // Check includePackages (empty = include all)
    if (config.includePackages.length > 0 && !config.includePackages.includes(pkg.name)) {
      skipped.push(pkg.name);
      log.debug("Not in include list", { name: pkg.name });
      continue;
    }

    included.push(pkg);
  }

  return { included, skipped };
}

// ─── Helpers ──────────────────────────────────────────────────

/**
 * Select the target version based on the upgrade policy.
 */
function selectTargetVersion(
  pkg: OutdatedPackage,
  target: DepshieldConfig["upgradeTarget"],
): string | null {
  const { current, wanted, latest } = pkg;

  // Validate semver
  if (!semver.valid(current) || !semver.valid(latest)) {
    return null;
  }

  switch (target) {
    case "patch": {
      // Only take patch bumps: major.minor must remain the same
      if (wanted && semver.valid(wanted)) {
        const diff = semver.diff(current, wanted);
        if (diff === "patch" || diff === "prepatch") {
          return wanted;
        }
      }
      // Also check latest if it happens to be a patch bump
      const latestDiff = semver.diff(current, latest);
      if (latestDiff === "patch" || latestDiff === "prepatch") {
        return latest;
      }
      return null;
    }

    case "minor": {
      // Allow patch and minor bumps
      // Use wanted first (respects the semver range), fall back to latest if it's minor
      if (wanted && semver.valid(wanted) && semver.gt(wanted, current)) {
        const diff = semver.diff(current, wanted);
        if (diff === "patch" || diff === "prepatch" || diff === "minor" || diff === "preminor") {
          return wanted;
        }
      }
      const latestDiff = semver.diff(current, latest);
      if (latestDiff === "patch" || latestDiff === "prepatch" || latestDiff === "minor" || latestDiff === "preminor") {
        return latest;
      }
      return null;
    }

    case "major": {
      // Allow any bump. Prefer wanted if it's ahead, otherwise latest.
      if (wanted && semver.valid(wanted) && semver.gt(wanted, current)) {
        return wanted;
      }
      if (semver.gt(latest, current)) {
        return latest;
      }
      return null;
    }

    case "latest":
      // Always go to latest
      if (semver.gt(latest, current)) {
        return latest;
      }
      return null;
  }
}

/**
 * Numeric rank for semver diff type: patch=1, minor=2, major=3.
 * Used for sorting (safest first).
 */
function semverDiffRank(from: string, to: string): number {
  const diff = semver.diff(from, to);
  switch (diff) {
    case "patch":
    case "prepatch":
      return 1;
    case "minor":
    case "preminor":
      return 2;
    case "major":
    case "premajor":
      return 3;
    default:
      return 4;
  }
}

/**
 * Read package.json and build a map of package name → dep type.
 */
async function getDepTypes(projectPath: string): Promise<Map<string, "dependency" | "devDependency">> {
  const map = new Map<string, "dependency" | "devDependency">();
  try {
    const raw = await readFile(path.join(projectPath, "package.json"), "utf-8");
    const pkg = JSON.parse(raw) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };

    for (const name of Object.keys(pkg.dependencies ?? {})) {
      map.set(name, "dependency");
    }
    for (const name of Object.keys(pkg.devDependencies ?? {})) {
      map.set(name, "devDependency");
    }
  } catch {
    // ignore
  }
  return map;
}
