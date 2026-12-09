import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The ingest source hash decides whether a deploy restarts the worker. It must
 * cover what the worker loads (and nothing else): hashing all of src/lib
 * restarted it on shopper-only commits and aborted the long Kuwait sweeps.
 */
const script = join(process.cwd(), "scripts/ingest-source.mjs");

function run(root: string, ...extra: string[]): string {
  return execFileSync(process.execPath, [script, root, ...extra], { encoding: "utf8" }).trim();
}

function tree(): string {
  const root = mkdtempSync(join(tmpdir(), "ingest-source-"));
  const write = (rel: string, body: string) => {
    const full = join(root, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, body);
  };
  write("worker/index.mjs", 'import { a } from "../src/lib/catalog/a.ts";\n');
  write("src/lib/catalog/a.ts", 'import { b } from "./b.ts";\nexport const a = 1;\n');
  write("src/lib/catalog/b.ts", "export const b = 2;\n");
  // Shopper-only modules live beside worker code in src/lib but are never
  // imported by it; editing them must not restart the worker.
  write("src/lib/results/u.ts", "export const shopper = 3;\n");
  write("src/components/Thing.tsx", "export const Thing = () => null;\n");
  write("db/migrations/0001_catalog.sql", "create table t();\n");
  write("package.json", "{}\n");
  write("package-lock.json", "{}\n");
  return root;
}

describe("ingest source hash", () => {
  it("ignores a shopper-only change and detects a worker-module change", () => {
    const root = tree();
    try {
      const before = run(root);
      expect(before).toMatch(/^[0-9a-f]{64}$/);

      writeFileSync(join(root, "src/lib/results/u.ts"), "export const shopper = 4;\n");
      writeFileSync(join(root, "src/components/Thing.tsx"), "export const Thing = () => 1;\n");
      expect(run(root)).toBe(before);

      writeFileSync(join(root, "src/lib/catalog/a.ts"), "export const a = 9;\n");
      expect(run(root)).not.toBe(before);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("counts the migrations the worker applies", () => {
    const root = tree();
    try {
      const before = run(root);
      writeFileSync(join(root, "db/migrations/0001_catalog.sql"), "create table t2();\n");
      expect(run(root)).not.toBe(before);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("fails instead of guessing when a relative import does not resolve", () => {
    const root = tree();
    try {
      writeFileSync(join(root, "worker/index.mjs"), 'import { gone } from "../src/lib/gone.ts";\n');
      expect(() => run(root)).toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("walks the real worker graph: catalog and retailer modules in, shopper code out", () => {
    const files = run(process.cwd(), "--list").split("\n");
    expect(files).toContain("worker/index.mjs");
    expect(files).toContain("src/lib/catalog/migrate.ts");
    expect(files).toContain("src/lib/retailers/worker.ts");
    expect(files).toContain("scripts/ts-path-loader.mjs");
    expect(files.some((file) => file.startsWith("db/"))).toBe(true);
    expect(files).not.toContain("src/lib/results/view.ts");
    expect(files.some((file) => file.startsWith("src/app/"))).toBe(false);
    expect(files.some((file) => file.startsWith("src/components/"))).toBe(false);
  });
});
