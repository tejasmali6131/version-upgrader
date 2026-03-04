import { describe, it, expect } from "vitest";
import { parseConfig, buildConfig } from "../src/config.js";

describe("parseConfig", () => {
  it("applies defaults for a minimal config", () => {
    const config = parseConfig({ repoPath: "/some/repo" });

    expect(config.repoPath).toBe("/some/repo");
    expect(config.upgradeTarget).toBe("minor");
    expect(config.maxFixAttempts).toBe(3);
    expect(config.installTimeout).toBe(5 * 60_000);
    expect(config.testTimeout).toBe(10 * 60_000);
    expect(config.jobTimeout).toBe(60 * 60_000);
    expect(config.excludePackages).toEqual([]);
    expect(config.includePackages).toEqual([]);
    expect(config.verbose).toBe(false);
  });

  it("accepts valid overrides", () => {
    const config = parseConfig({
      repoPath: "/repo",
      upgradeTarget: "major",
      maxFixAttempts: 5,
      verbose: true,
      excludePackages: ["lodash"],
    });

    expect(config.upgradeTarget).toBe("major");
    expect(config.maxFixAttempts).toBe(5);
    expect(config.verbose).toBe(true);
    expect(config.excludePackages).toEqual(["lodash"]);
  });

  it("rejects missing repoPath", () => {
    expect(() => parseConfig({})).toThrow();
  });

  it("rejects empty repoPath", () => {
    expect(() => parseConfig({ repoPath: "" })).toThrow();
  });

  it("rejects invalid upgradeTarget", () => {
    expect(() =>
      parseConfig({ repoPath: "/repo", upgradeTarget: "everything" }),
    ).toThrow();
  });

  it("rejects maxFixAttempts out of range", () => {
    expect(() =>
      parseConfig({ repoPath: "/repo", maxFixAttempts: 99 }),
    ).toThrow();
  });

  it("rejects invalid packageManager", () => {
    expect(() =>
      parseConfig({ repoPath: "/repo", packageManager: "yarn" }),
    ).toThrow();
  });

  it("accepts optional packageManager override", () => {
    const config = parseConfig({ repoPath: "/repo", packageManager: "pnpm" });
    expect(config.packageManager).toBe("pnpm");
  });
});

describe("buildConfig", () => {
  it("applies env var overrides", () => {
    process.env.DEPSHIELD_UPGRADE_TARGET = "major";
    process.env.DEPSHIELD_VERBOSE = "true";

    try {
      const config = buildConfig({ repoPath: "/repo" });
      expect(config.upgradeTarget).toBe("major");
      expect(config.verbose).toBe(true);
    } finally {
      delete process.env.DEPSHIELD_UPGRADE_TARGET;
      delete process.env.DEPSHIELD_VERBOSE;
    }
  });

  it("CLI args override env vars", () => {
    process.env.DEPSHIELD_UPGRADE_TARGET = "major";

    try {
      const config = buildConfig({ repoPath: "/repo", upgradeTarget: "patch" });
      expect(config.upgradeTarget).toBe("patch");
    } finally {
      delete process.env.DEPSHIELD_UPGRADE_TARGET;
    }
  });
});
