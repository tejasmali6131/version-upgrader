import { z } from "zod/v4";
import type { DepshieldConfig } from "./types.js";

/**
 * Zod schema for validating DepShield configuration.
 * Defaults provide a zero-config experience for standard Node projects.
 */
export const configSchema = z.object({
  repoPath: z
    .string()
    .min(1, "repoPath is required"),

  packageManager: z
    .enum(["npm", "pnpm"])
    .optional()
    .describe("Override auto-detected package manager"),

  upgradeTarget: z
    .enum(["patch", "minor", "major", "latest"])
    .default("minor"),

  maxFixAttempts: z
    .number()
    .int()
    .min(0)
    .max(10)
    .default(3),

  installTimeout: z
    .number()
    .int()
    .min(5_000)
    .default(5 * 60_000), // 5 minutes

  testTimeout: z
    .number()
    .int()
    .min(5_000)
    .default(10 * 60_000), // 10 minutes

  jobTimeout: z
    .number()
    .int()
    .min(60_000)
    .default(60 * 60_000), // 60 minutes

  excludePackages: z
    .array(z.string())
    .default([]),

  includePackages: z
    .array(z.string())
    .default([]),

  testCommand: z
    .string()
    .optional(),

  installCommand: z
    .string()
    .optional(),

  verbose: z
    .boolean()
    .default(false),
});

/**
 * Parse and validate a raw config object.
 * Throws a descriptive ZodError if validation fails.
 */
export function parseConfig(raw: unknown): DepshieldConfig {
  return configSchema.parse(raw) as DepshieldConfig;
}

/**
 * Build a config from CLI args + env vars + defaults.
 * Priority: CLI args > env vars > defaults.
 */
export function buildConfig(cliArgs: Partial<DepshieldConfig> & { repoPath: string }): DepshieldConfig {
  const envOverrides: Record<string, unknown> = {};

  if (process.env.DEPSHIELD_UPGRADE_TARGET) {
    envOverrides.upgradeTarget = process.env.DEPSHIELD_UPGRADE_TARGET;
  }
  if (process.env.DEPSHIELD_MAX_FIX_ATTEMPTS) {
    envOverrides.maxFixAttempts = Number(process.env.DEPSHIELD_MAX_FIX_ATTEMPTS);
  }
  if (process.env.DEPSHIELD_VERBOSE === "true") {
    envOverrides.verbose = true;
  }
  if (process.env.DEPSHIELD_PACKAGE_MANAGER) {
    envOverrides.packageManager = process.env.DEPSHIELD_PACKAGE_MANAGER;
  }

  // CLI args take priority over env overrides
  const merged = { ...envOverrides, ...cliArgs };
  return parseConfig(merged);
}
