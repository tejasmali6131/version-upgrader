import { readdir, readFile, access } from "node:fs/promises";
import path from "node:path";
import { createLogger } from "./logger.js";
import { detectPackageManager } from "./detect-pm.js";
import type { SubProject } from "./types.js";

const log = createLogger("workspace");

/**
 * Directories to always skip when scanning for sub-projects.
 * These either contain vendor code or are not project roots.
 */
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".vscode",
  ".idea",
  ".vite",
  ".cache",
  ".turbo",
  ".parcel-cache",
  ".svelte-kit",
  "dist",
  "build",
  "out",
  "coverage",
  ".next",
  ".nuxt",
]);

/** Maximum depth to search for sub-projects. */
const MAX_DEPTH = 3;

/**
 * Discover all sub-projects within a repository root.
 *
 * Walks the directory tree (up to MAX_DEPTH levels) looking for directories
 * that contain a `package.json`. Skips node_modules, .git, build outputs, etc.
 *
 * Returns sub-projects sorted by relative path depth (shallow first).
 */
export async function discoverSubProjects(repoRoot: string): Promise<SubProject[]> {
  log.info("Scanning for sub-projects", { root: repoRoot, maxDepth: MAX_DEPTH });

  const subProjects: SubProject[] = [];
  await walkDir(repoRoot, repoRoot, 0, subProjects);

  // Sort by depth (shallow first), then alphabetically
  subProjects.sort((a, b) => {
    const depthA = a.relativePath.split(/[\\/]/).length;
    const depthB = b.relativePath.split(/[\\/]/).length;
    if (depthA !== depthB) return depthA - depthB;
    return a.relativePath.localeCompare(b.relativePath);
  });

  log.info("Sub-project discovery complete", {
    found: subProjects.length,
    paths: subProjects.map((p) => p.relativePath),
  });

  return subProjects;
}

async function walkDir(
  dir: string,
  repoRoot: string,
  depth: number,
  results: SubProject[],
): Promise<void> {
  if (depth > MAX_DEPTH) return;

  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return; // can't read directory, skip
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (SKIP_DIRS.has(entry.name)) continue;
    // Skip all hidden/dot directories not explicitly listed (e.g. .vite, .cache)
    if (entry.name.startsWith(".")) continue;

    const subDir = path.join(dir, entry.name);
    const pkgPath = path.join(subDir, "package.json");

    if (await fileExists(pkgPath)) {
      const subProject = await analyzeSubProject(subDir, repoRoot, pkgPath);
      if (subProject) {
        // Skip directories with no dependencies and no scripts — not real projects
        // (e.g. auto-generated package.json in cache/temp directories)
        if (subProject.depCount === 0 && !subProject.hasTests && !subProject.hasBuild) {
          log.debug("Skipping empty sub-project (no deps, no scripts)", {
            path: subProject.relativePath,
          });
        } else {
          results.push(subProject);
          log.debug("Found sub-project", {
            path: subProject.relativePath,
            name: subProject.name,
            pm: subProject.pm,
            hasTests: subProject.hasTests,
            depCount: subProject.depCount,
          });
        }
      }
    }

    // Continue walking deeper regardless (the sub-project may have its own sub-projects)
    await walkDir(subDir, repoRoot, depth + 1, results);
  }
}

async function analyzeSubProject(
  dir: string,
  repoRoot: string,
  pkgPath: string,
): Promise<SubProject | null> {
  try {
    const raw = await readFile(pkgPath, "utf-8");
    const pkg = JSON.parse(raw) as {
      name?: string;
      scripts?: Record<string, string>;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };

    const detection = await detectPackageManager(dir);

    const deps = Object.keys(pkg.dependencies ?? {}).length;
    const devDeps = Object.keys(pkg.devDependencies ?? {}).length;

    const hasTests = hasRealTestScript(pkg.scripts);
    const hasBuild = !!(pkg.scripts?.build);

    const relativePath = path.relative(repoRoot, dir).replace(/\\/g, "/");

    return {
      path: dir,
      relativePath,
      name: pkg.name,
      pm: detection.pm,
      pmSource: detection.source,
      hasTests,
      hasBuild,
      depCount: deps + devDeps,
    };
  } catch (err) {
    log.warn("Could not analyze sub-project", { dir, error: String(err) });
    return null;
  }
}

/**
 * Check if the package.json has a real test script (not the npm default placeholder).
 */
function hasRealTestScript(scripts?: Record<string, string>): boolean {
  if (!scripts?.test) return false;
  // npm init creates: echo "Error: no test specified" && exit 1
  return !scripts.test.includes("Error: no test specified");
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}
