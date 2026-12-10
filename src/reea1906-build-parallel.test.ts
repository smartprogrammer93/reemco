import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The box built the images only after the checks passed, so a deploy spent
 * ~72 s building with production already waiting. The build now runs beside
 * the checks; a red check simply never deploys the image. The rollback path
 * must stay unchanged.
 */
const workflow = readFileSync(join(process.cwd(), ".github/workflows/deploy-selfhosted.yml"), "utf8");

function job(name: string): string {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  expect(start).toBeGreaterThan(-1);
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/\n  [a-z][a-z-]*:\n/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

describe("build beside the checks", () => {
  it("runs a build job on a push, in parallel with the checks", () => {
    const build = job("build");
    expect(build).toContain("if: github.event_name != 'pull_request'");
    expect(build).toContain("name: Sync infra to host");
    expect(build).toContain("name: Build image on host (skip only for a cached rollback artifact)");
    expect(build).toContain("name: Build ingest worker image on host");
    expect(build).toContain("--target ingest");
    // No `needs` on checks: the build starts with the checks, not after them.
    expect(build).not.toMatch(/\n    needs:/);
  });

  it("deploys only a green gate plus a successful build", () => {
    const deploy = job("deploy");
    expect(deploy).toContain("needs: [preflight, checks, build]");
    expect(deploy).toContain("needs.build.result == 'success'");
    expect(deploy).toContain("needs.checks.result == 'success'");
    expect(deploy).toContain("needs.preflight.outputs.skip_checks == 'true'");
  });

  it("keeps the deploy job free of the build steps it no longer owns", () => {
    const deploy = job("deploy");
    expect(deploy).not.toContain("name: Sync infra to host");
    expect(deploy).not.toContain("name: Build image on host");
    expect(deploy).not.toContain("name: Build ingest worker image on host");
    expect(deploy).toContain("name: Deploy pinned tag");
  });

  it("keeps the rollback path unchanged", () => {
    const build = job("build");
    expect(build).toContain('if [ -n "${{ inputs.rollback_sha }}" ] && $SSH "$TARGET" "docker image inspect $IMAGE_REPO:$TAG');
    expect(build).toContain("if: inputs.rollback_sha == ''");
    expect(job("deploy")).toContain("inputs.rollback_sha != ''");
    // Disk hygiene stays in the deploy job, as the board required.
    expect(job("deploy")).toContain("name: Prune old images and build cache on host");
  });
});
