import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A worker that cannot start used to deploy green: nothing booted it in CI, and
 * `compose up` exits 0 even when the container crash-loops. These gates make a
 * broken worker fail before it can reach production.
 */
const workflow = readFileSync(join(process.cwd(), ".github/workflows/deploy-selfhosted.yml"), "utf8");
const deploy = readFileSync(join(process.cwd(), "infra/scripts/deploy.sh"), "utf8");
const tsconfig = JSON.parse(readFileSync(join(process.cwd(), "tsconfig.json"), "utf8"));

describe("worker boot gates", () => {
  it("makes tsc reject a value import of a type", () => {
    expect(tsconfig.compilerOptions.verbatimModuleSyntax).toBe(true);
  });

  it("boots the worker under Node type stripping in CI and expects the fatal", () => {
    expect(workflow).toContain("worker-boot");
    expect(workflow).toContain("DATABASE_URL= node --experimental-strip-types worker/index.mjs");
    expect(workflow).toContain("DATABASE_URL is not set");
  });

  it("watches the restarted worker for 60 s and fails on a restart or a stopped container", () => {
    expect(deploy).toContain("verify_ingest_started() {");
    expect(deploy).toContain("{{.RestartCount}}");
    expect(deploy).toContain("{{.State.Running}}");
    expect(deploy).toContain("stayed up for 60 s");
    // The deploy path treats a worker that did not come up as a failure.
    expect(deploy).toContain('if ! reconcile_ingest "$TAG"; then');
    expect(deploy).toContain("FAILED: the ingest worker did not come up on $TAG");
  });

  it("only skips the 60 s watch when the worker is left untouched", () => {
    const fn = deploy.slice(deploy.indexOf("reconcile_ingest() {"), deploy.indexOf("\n}\n", deploy.indexOf("reconcile_ingest() {")));
    expect(fn).toContain("ingest source unchanged");
    expect(fn).toContain("verify_ingest_started");
  });
});
