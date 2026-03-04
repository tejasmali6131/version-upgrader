/**
 * Shared types used across all modules.
 */

/** Supported package managers. */
export type PackageManager = "npm" | "pnpm";

/** How the package manager was detected. */
export type DetectionSource =
  | "packageManager-field"
  | "lockfile"
  | "fallback";

export interface DetectionResult {
  pm: PackageManager;
  source: DetectionSource;
  /** The raw value from package.json#packageManager, if present. */
  rawField?: string;
}

/** Outcome of a single shell command execution. */
export interface CommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  durationMs: number;
}

/** Result of the baseline validation step. */
export interface BaselineResult {
  installOk: boolean;
  testsOk: boolean;
  installOutput: CommandResult;
  testOutput?: CommandResult;
  nodeVersion: string;
  detectedNodeVersion?: string; // from .nvmrc / engines.node
}

/** A discovered sub-project within a repo. */
export interface SubProject {
  /** Absolute path to the sub-project root (directory containing package.json). */
  path: string;
  /** Relative path from the repo root (e.g. "planning-poker/backend"). */
  relativePath: string;
  /** The name field from package.json, if present. */
  name?: string;
  /** Detected package manager for this sub-project. */
  pm: PackageManager;
  /** Detection source for the package manager. */
  pmSource: DetectionSource;
  /** Whether this sub-project has a test script. */
  hasTests: boolean;
  /** Whether this sub-project has a build script. */
  hasBuild: boolean;
  /** Number of dependencies + devDependencies. */
  depCount: number;
}

/** Result of the baseline validation for a single sub-project. */
export interface SubProjectBaselineResult {
  subProject: SubProject;
  baseline: BaselineResult;
}

/** Full scan result for a repo with sub-projects. */
export interface ScanResult {
  /** Root-level baseline result. */
  root: {
    pm: PackageManager;
    pmSource: DetectionSource;
    baseline: BaselineResult;
  };
  /** Discovered sub-projects and their baseline results. */
  subProjects: SubProjectBaselineResult[];
}

/** Top-level run configuration — validated with Zod at startup. */
export interface DepshieldConfig {
  /** Absolute path to the target repository root. */
  repoPath: string;

  /** Override auto-detected package manager. */
  packageManager?: PackageManager;

  /** Semver upgrade policy. */
  upgradeTarget: "patch" | "minor" | "major" | "latest";

  /** Max LLM fix attempts per dependency. */
  maxFixAttempts: number;

  /** Install command timeout in ms. */
  installTimeout: number;

  /** Test command timeout in ms. */
  testTimeout: number;

  /** Overall job timeout in ms. */
  jobTimeout: number;

  /** Packages to never upgrade. */
  excludePackages: string[];

  /** Packages to always upgrade (empty = all). */
  includePackages: string[];

  /** Custom test command override (default: detected from scripts). */
  testCommand?: string;

  /** Custom install command override. */
  installCommand?: string;

  /** Enable verbose logging. */
  verbose: boolean;
}
