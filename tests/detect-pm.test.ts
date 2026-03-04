import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { detectPackageManager } from "../src/detect-pm.js";

/**
 * Tests for FR3 — Package Manager Auto-Detection.
 *
 * Detection priority:
 *   1. package.json#packageManager field
 *   2. Lockfile presence
 *   3. Fallback to npm
 */

let tmpDir: string;

beforeEach(async () => {
  tmpDir = path.join(os.tmpdir(), `depshield-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(tmpDir, { recursive: true });
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

// Helper to create package.json with optional fields
async function writePkgJson(fields: Record<string, unknown> = {}) {
  await writeFile(
    path.join(tmpDir, "package.json"),
    JSON.stringify({ name: "test-repo", version: "1.0.0", ...fields }, null, 2),
  );
}

// Helper to create a lockfile
async function touchFile(name: string) {
  await writeFile(path.join(tmpDir, name), "");
}

describe("detectPackageManager", () => {
  // ── Strategy 1: packageManager field ──

  describe("packageManager field", () => {
    it("detects pnpm from packageManager field", async () => {
      await writePkgJson({ packageManager: "pnpm@9.1.0" });

      const result = await detectPackageManager(tmpDir);

      expect(result.pm).toBe("pnpm");
      expect(result.source).toBe("packageManager-field");
      expect(result.rawField).toBe("pnpm@9.1.0");
    });

    it("detects npm from packageManager field", async () => {
      await writePkgJson({ packageManager: "npm@10.2.0" });

      const result = await detectPackageManager(tmpDir);

      expect(result.pm).toBe("npm");
      expect(result.source).toBe("packageManager-field");
    });

    it("ignores packageManager field with unrecognized value", async () => {
      await writePkgJson({ packageManager: "yarn@4.0.0" });
      await touchFile("package-lock.json");

      const result = await detectPackageManager(tmpDir);

      // Should fall through to lockfile detection
      expect(result.pm).toBe("npm");
      expect(result.source).toBe("lockfile");
    });

    it("packageManager field takes priority over lockfile", async () => {
      await writePkgJson({ packageManager: "pnpm@9.0.0" });
      await touchFile("package-lock.json"); // npm lockfile present but should be ignored

      const result = await detectPackageManager(tmpDir);

      expect(result.pm).toBe("pnpm");
      expect(result.source).toBe("packageManager-field");
    });
  });

  // ── Strategy 2: Lockfile detection ──

  describe("lockfile detection", () => {
    it("detects npm from package-lock.json", async () => {
      await writePkgJson();
      await touchFile("package-lock.json");

      const result = await detectPackageManager(tmpDir);

      expect(result.pm).toBe("npm");
      expect(result.source).toBe("lockfile");
    });

    it("detects pnpm from pnpm-lock.yaml", async () => {
      await writePkgJson();
      await touchFile("pnpm-lock.yaml");

      const result = await detectPackageManager(tmpDir);

      expect(result.pm).toBe("pnpm");
      expect(result.source).toBe("lockfile");
    });

    it("prefers pnpm-lock.yaml over package-lock.json when both exist", async () => {
      await writePkgJson();
      await touchFile("pnpm-lock.yaml");
      await touchFile("package-lock.json");

      const result = await detectPackageManager(tmpDir);

      // pnpm-lock.yaml is checked first in our detection order
      expect(result.pm).toBe("pnpm");
      expect(result.source).toBe("lockfile");
    });
  });

  // ── Strategy 3: Fallback ──

  describe("fallback", () => {
    it("falls back to npm when no signals present", async () => {
      await writePkgJson(); // no packageManager field, no lockfile

      const result = await detectPackageManager(tmpDir);

      expect(result.pm).toBe("npm");
      expect(result.source).toBe("fallback");
    });

    it("falls back to npm when directory has no package.json", async () => {
      // tmpDir exists but is empty
      const result = await detectPackageManager(tmpDir);

      expect(result.pm).toBe("npm");
      expect(result.source).toBe("fallback");
    });
  });

  // ── Edge cases ──

  describe("edge cases", () => {
    it("handles packageManager field without version", async () => {
      await writePkgJson({ packageManager: "pnpm" });

      const result = await detectPackageManager(tmpDir);

      expect(result.pm).toBe("pnpm");
      expect(result.source).toBe("packageManager-field");
    });

    it("handles packageManager field with extra whitespace", async () => {
      await writePkgJson({ packageManager: " npm@10.0.0 " });

      // The split on @ and trim should handle this
      const result = await detectPackageManager(tmpDir);

      expect(result.pm).toBe("npm");
      expect(result.source).toBe("packageManager-field");
    });

    it("handles non-string packageManager field gracefully", async () => {
      await writePkgJson({ packageManager: 123 });
      await touchFile("pnpm-lock.yaml");

      const result = await detectPackageManager(tmpDir);

      // Should skip invalid field and fall through to lockfile
      expect(result.pm).toBe("pnpm");
      expect(result.source).toBe("lockfile");
    });
  });
});
