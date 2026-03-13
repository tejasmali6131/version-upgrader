import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { discoverSubProjects } from "../src/workspace.js";

let tmpDir: string;

beforeEach(async () => {
  tmpDir = path.join(os.tmpdir(), `depshield-ws-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(tmpDir, { recursive: true });
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

async function writePkgJson(dir: string, content: Record<string, unknown> = {}) {
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "test", version: "1.0.0", ...content }, null, 2),
  );
}

async function touchFile(filePath: string) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, "");
}

describe("discoverSubProjects", () => {
  it("returns empty array when no sub-projects exist", async () => {
    await writePkgJson(tmpDir); // root only, no subdirs
    const results = await discoverSubProjects(tmpDir);
    expect(results).toEqual([]);
  });

  it("discovers frontend and backend sub-projects", async () => {
    await writePkgJson(tmpDir);
    await writePkgJson(path.join(tmpDir, "frontend"), {
      name: "frontend",
      scripts: { test: "jest", build: "react-scripts build" },
      dependencies: { react: "^19.0.0" },
    });
    await writePkgJson(path.join(tmpDir, "backend"), {
      name: "backend",
      scripts: { test: "jest", start: "node server.js" },
      dependencies: { express: "^4.0.0" },
      devDependencies: { jest: "^29.0.0" },
    });

    const results = await discoverSubProjects(tmpDir);

    expect(results).toHaveLength(2);

    const names = results.map((r) => r.relativePath).sort();
    expect(names).toEqual(["backend", "frontend"]);

    const backend = results.find((r) => r.relativePath === "backend")!;
    expect(backend.name).toBe("backend");
    expect(backend.hasTests).toBe(true);
    expect(backend.depCount).toBe(2); // express + jest

    const frontend = results.find((r) => r.relativePath === "frontend")!;
    expect(frontend.name).toBe("frontend");
    expect(frontend.hasTests).toBe(true);
    expect(frontend.hasBuild).toBe(true);
  });

  it("discovers nested sub-projects (e.g. planning-poker/backend)", async () => {
    await writePkgJson(tmpDir);
    await writePkgJson(path.join(tmpDir, "app"), { name: "app", dependencies: { concurrently: "^8.0.0" } });
    await writePkgJson(path.join(tmpDir, "app", "backend"), {
      name: "app-backend",
      scripts: { test: "jest" },
      dependencies: { express: "^4.0.0" },
    });
    await writePkgJson(path.join(tmpDir, "app", "frontend"), {
      name: "app-frontend",
      dependencies: { react: "^19.0.0" },
    });

    const results = await discoverSubProjects(tmpDir);

    expect(results.length).toBe(3);

    const paths = results.map((r) => r.relativePath);
    expect(paths).toContain("app");
    expect(paths).toContain("app/backend");
    expect(paths).toContain("app/frontend");
  });

  it("skips node_modules directories", async () => {
    await writePkgJson(tmpDir);
    await writePkgJson(path.join(tmpDir, "node_modules", "some-pkg"), {
      name: "some-pkg",
    });

    const results = await discoverSubProjects(tmpDir);
    expect(results).toEqual([]);
  });

  it("skips dist and build directories", async () => {
    await writePkgJson(tmpDir);
    await writePkgJson(path.join(tmpDir, "dist"), { name: "dist-output" });
    await writePkgJson(path.join(tmpDir, "build"), { name: "build-output" });

    const results = await discoverSubProjects(tmpDir);
    expect(results).toEqual([]);
  });

  it("detects package manager per sub-project", async () => {
    await writePkgJson(tmpDir);

    // npm sub-project (has package-lock.json)
    await writePkgJson(path.join(tmpDir, "api"), { name: "api", dependencies: { express: "^4.0.0" } });
    await touchFile(path.join(tmpDir, "api", "package-lock.json"));

    // pnpm sub-project (has pnpm-lock.yaml)
    await writePkgJson(path.join(tmpDir, "web"), { name: "web", dependencies: { react: "^19.0.0" } });
    await touchFile(path.join(tmpDir, "web", "pnpm-lock.yaml"));

    const results = await discoverSubProjects(tmpDir);

    const api = results.find((r) => r.relativePath === "api")!;
    expect(api.pm).toBe("npm");

    const web = results.find((r) => r.relativePath === "web")!;
    expect(web.pm).toBe("pnpm");
  });

  it("identifies sub-projects without a real test script", async () => {
    await writePkgJson(tmpDir);
    await writePkgJson(path.join(tmpDir, "lib"), {
      name: "lib",
      scripts: { test: 'echo "Error: no test specified" && exit 1' },
      dependencies: { lodash: "^4.0.0" },
    });

    const results = await discoverSubProjects(tmpDir);
    const lib = results.find((r) => r.relativePath === "lib")!;
    expect(lib.hasTests).toBe(false);
  });

  it("sorts results by depth then alphabetically", async () => {
    await writePkgJson(tmpDir);
    await writePkgJson(path.join(tmpDir, "z-pkg"), { name: "z", dependencies: { a: "1.0.0" } });
    await writePkgJson(path.join(tmpDir, "a-pkg"), { name: "a", dependencies: { b: "1.0.0" } });
    await writePkgJson(path.join(tmpDir, "a-pkg", "nested"), { name: "nested", dependencies: { c: "1.0.0" } });

    const results = await discoverSubProjects(tmpDir);
    const paths = results.map((r) => r.relativePath);

    // Shallow first, then alphabetically
    expect(paths).toEqual(["a-pkg", "z-pkg", "a-pkg/nested"]);
  });
});
