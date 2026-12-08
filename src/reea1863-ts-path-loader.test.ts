import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

/**
 * REEA-1863 — the ingest worker runs the repo's TypeScript under plain `node`
 * with `scripts/ts-path-loader.mjs`. A `@/` specifier that names BOTH a file and
 * a directory (`src/lib/departments.ts` and `src/lib/departments/home.ts`) used
 * to resolve the directory, and Node refused it with ERR_UNSUPPORTED_DIR_IMPORT,
 * so the worker crash-looped on every start. This test runs the real loader
 * against the real tree.
 */
describe("ingest worker module loader", () => {
  const run = (specifier: string) =>
    spawnSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "--input-type=module",
        "-e",
        `import { register } from "node:module"; register("./scripts/ts-path-loader.mjs", import.meta.url); await import(${JSON.stringify(specifier)});`,
      ],
      { cwd: process.cwd(), encoding: "utf8", timeout: 30_000 },
    );

  it("resolves a file that shares its name with a directory", () => {
    const result = run("@/lib/departments");
    expect(result.stderr).not.toContain("ERR_UNSUPPORTED_DIR_IMPORT");
    expect(result.status).toBe(0);
  });

  it("still resolves a module inside that directory", () => {
    const result = run("@/lib/departments/home");
    expect(result.stderr).not.toContain("ERR_UNSUPPORTED_DIR_IMPORT");
    expect(result.status).toBe(0);
  });
});
