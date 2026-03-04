import { readFile, access } from "node:fs/promises";
import path from "node:path";
import { createLogger } from "./logger.js";
import type { DetectionResult, PackageManager } from "./types.js";

const log = createLogger("detect-pm");

/**
 * Detect the package manager for a Node.js project.
 *
 * Detection order (per PRD FR3):
 *   1. package.json#packageManager field (preferred)
 *   2. Lockfile presence: package-lock.json → npm, pnpm-lock.yaml → pnpm
 *   3. Fallback to npm
 */
export async function detectPackageManager(repoPath: string): Promise<DetectionResult> {
  // --- Strategy 1: packageManager field in package.json ---
  const pkgJsonPath = path.join(repoPath, "package.json");
  try {
    const raw = await readFile(pkgJsonPath, "utf-8");
    const pkg = JSON.parse(raw) as { packageManager?: string };

    if (pkg.packageManager && typeof pkg.packageManager === "string") {
      const pm = parsePackageManagerField(pkg.packageManager);
      if (pm) {
        log.info("Detected from package.json#packageManager", {
          pm,
          raw: pkg.packageManager,
        });
        return { pm, source: "packageManager-field", rawField: pkg.packageManager };
      }
      log.warn("Unrecognized packageManager field value", {
        value: pkg.packageManager,
      });
    }
  } catch (err) {
    log.warn("Could not read package.json", { path: pkgJsonPath, error: String(err) });
  }

  // --- Strategy 2: Lockfile detection ---
  const lockfileChecks: Array<{ file: string; pm: PackageManager }> = [
    { file: "pnpm-lock.yaml", pm: "pnpm" },
    { file: "package-lock.json", pm: "npm" },
  ];

  for (const { file, pm } of lockfileChecks) {
    const lockPath = path.join(repoPath, file);
    if (await fileExists(lockPath)) {
      log.info("Detected from lockfile", { pm, lockfile: file });
      return { pm, source: "lockfile" };
    }
  }

  // --- Strategy 3: Fallback ---
  log.warn("No lockfile found, falling back to npm");
  return { pm: "npm", source: "fallback" };
}

/**
 * Parse the packageManager field (e.g. "pnpm@9.1.0" or "npm@10.2.0").
 * Returns the package manager name or null if unrecognized.
 */
function parsePackageManagerField(value: string): PackageManager | null {
  const name = value.split("@")[0]?.toLowerCase().trim();
  if (name === "npm" || name === "pnpm") {
    return name;
  }
  return null;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}
