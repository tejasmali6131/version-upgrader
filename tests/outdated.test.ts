import { describe, it, expect } from "vitest";
import { filterByUpgradeTarget, applyPackageFilters } from "../src/outdated.js";
import type { DepshieldConfig, OutdatedPackage } from "../src/types.js";

function makePackage(overrides: Partial<OutdatedPackage> = {}): OutdatedPackage {
  return {
    name: "test-pkg",
    current: "1.0.0",
    wanted: "1.0.1",
    latest: "2.0.0",
    type: "dependency",
    projectPath: "/tmp/fake",
    ...overrides,
  };
}

function makeConfig(overrides: Partial<DepshieldConfig> = {}): DepshieldConfig {
  return {
    repoPath: "/tmp/fake",
    upgradeTarget: "minor",
    maxFixAttempts: 3,
    installTimeout: 300_000,
    testTimeout: 600_000,
    jobTimeout: 3_600_000,
    excludePackages: [],
    includePackages: [],
    verbose: false,
    ...overrides,
  };
}

describe("filterByUpgradeTarget", () => {
  describe("patch mode", () => {
    it("includes packages with patch bumps only", () => {
      const packages = [
        makePackage({ name: "a", current: "1.2.3", wanted: "1.2.5", latest: "2.0.0" }),
        makePackage({ name: "b", current: "1.2.3", wanted: "1.3.0", latest: "1.3.0" }),
        makePackage({ name: "c", current: "1.2.3", wanted: "1.2.3", latest: "1.2.4" }),
      ];

      const result = filterByUpgradeTarget(packages, "patch");

      // "a" has wanted=1.2.5 which is a patch bump ✓
      // "b" has wanted=1.3.0 which is minor, latest=1.3.0 is minor — skip
      // "c" current=wanted, latest=1.2.4 is patch ✓
      expect(result).toHaveLength(2);
      expect(result[0].name).toBe("a");
      expect(result[0].targetVersion).toBe("1.2.5");
      expect(result[1].name).toBe("c");
      expect(result[1].targetVersion).toBe("1.2.4");
    });

    it("skips when current equals wanted and latest is major", () => {
      const packages = [
        makePackage({ name: "a", current: "1.0.0", wanted: "1.0.0", latest: "2.0.0" }),
      ];

      const result = filterByUpgradeTarget(packages, "patch");
      expect(result).toHaveLength(0);
    });
  });

  describe("minor mode", () => {
    it("includes patch and minor bumps", () => {
      const packages = [
        makePackage({ name: "patch-pkg", current: "1.0.0", wanted: "1.0.5", latest: "2.0.0" }),
        makePackage({ name: "minor-pkg", current: "1.0.0", wanted: "1.3.0", latest: "2.0.0" }),
        makePackage({ name: "major-pkg", current: "1.0.0", wanted: "1.0.0", latest: "2.0.0" }),
      ];

      const result = filterByUpgradeTarget(packages, "minor");

      // patch-pkg: wanted=1.0.5 (patch) ✓
      // minor-pkg: wanted=1.3.0 (minor) ✓
      // major-pkg: wanted=current, latest=2.0.0 (major) — skip
      expect(result).toHaveLength(2);
      expect(result.map((r) => r.name).sort()).toEqual(["minor-pkg", "patch-pkg"]);
    });

    it("sorts patch bumps before minor bumps", () => {
      const packages = [
        makePackage({ name: "minor-first", current: "1.0.0", wanted: "1.1.0", latest: "1.1.0" }),
        makePackage({ name: "patch-first", current: "1.0.0", wanted: "1.0.1", latest: "1.0.1" }),
      ];

      const result = filterByUpgradeTarget(packages, "minor");
      expect(result[0].name).toBe("patch-first");
      expect(result[1].name).toBe("minor-first");
    });
  });

  describe("major mode", () => {
    it("includes all bumps up to major", () => {
      const packages = [
        makePackage({ name: "a", current: "1.0.0", wanted: "1.0.5", latest: "3.0.0" }),
        makePackage({ name: "b", current: "1.0.0", wanted: "2.0.0", latest: "2.0.0" }),
      ];

      const result = filterByUpgradeTarget(packages, "major");
      expect(result).toHaveLength(2);
    });
  });

  describe("latest mode", () => {
    it("always targets latest version", () => {
      const packages = [
        makePackage({ name: "a", current: "1.0.0", wanted: "1.0.0", latest: "5.0.0" }),
      ];

      const result = filterByUpgradeTarget(packages, "latest");
      expect(result).toHaveLength(1);
      expect(result[0].targetVersion).toBe("5.0.0");
    });

    it("skips when already at latest", () => {
      const packages = [
        makePackage({ name: "a", current: "5.0.0", wanted: "5.0.0", latest: "5.0.0" }),
      ];

      const result = filterByUpgradeTarget(packages, "latest");
      expect(result).toHaveLength(0);
    });
  });

  it("skips packages with invalid semver", () => {
    const packages = [
      makePackage({ name: "bad", current: "not-semver", latest: "1.0.0" }),
    ];

    const result = filterByUpgradeTarget(packages, "minor");
    expect(result).toHaveLength(0);
  });
});

describe("applyPackageFilters", () => {
  it("excludes packages in excludePackages list", () => {
    const packages = [
      makePackage({ name: "keep" }),
      makePackage({ name: "drop" }),
      makePackage({ name: "also-keep" }),
    ];

    const config = makeConfig({ excludePackages: ["drop"] });
    const result = applyPackageFilters(packages, config);

    expect(result.included).toHaveLength(2);
    expect(result.skipped).toEqual(["drop"]);
  });

  it("only includes packages in includePackages list", () => {
    const packages = [
      makePackage({ name: "a" }),
      makePackage({ name: "b" }),
      makePackage({ name: "c" }),
    ];

    const config = makeConfig({ includePackages: ["b"] });
    const result = applyPackageFilters(packages, config);

    expect(result.included).toHaveLength(1);
    expect(result.included[0].name).toBe("b");
    expect(result.skipped).toEqual(["a", "c"]);
  });

  it("returns all when no filters set", () => {
    const packages = [
      makePackage({ name: "a" }),
      makePackage({ name: "b" }),
    ];

    const config = makeConfig();
    const result = applyPackageFilters(packages, config);

    expect(result.included).toHaveLength(2);
    expect(result.skipped).toHaveLength(0);
  });

  it("exclude takes priority over include", () => {
    const packages = [
      makePackage({ name: "both" }),
    ];

    const config = makeConfig({
      excludePackages: ["both"],
      includePackages: ["both"],
    });
    const result = applyPackageFilters(packages, config);

    expect(result.included).toHaveLength(0);
    expect(result.skipped).toEqual(["both"]);
  });
});
