import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * REEA-1843 — the deploy readiness gate must not wait on a streamed body.
 *
 * `/` streams its live sections, so its BODY took 7–32 s while the ingest queue
 * was writing; the old `curl -s -m 15 /` GET then reported `200000` (a 200
 * status followed by the `|| echo 000` fallback for the cut transfer) and the
 * deploy stopped a healthy slot. Three consecutive deploys were rolled back
 * that way. These assertions pin the fix in the real script.
 */
const deploy = readFileSync(join(process.cwd(), "infra/scripts/deploy.sh"), "utf8");

function waitReady(): string {
  const start = deploy.indexOf("wait_ready() {");
  expect(start).toBeGreaterThan(-1);
  const end = deploy.indexOf("\n}\n", start);
  expect(end).toBeGreaterThan(start);
  return deploy.slice(start, end + 1);
}

describe("REEA-1843 deploy readiness", () => {
  it("probes the home slot with HEAD, so a streamed body cannot fail it", () => {
    const body = waitReady();
    expect(body).toMatch(/curl -sI -o \/dev\/null -w '%\{http_code\}'/);
    expect(body).not.toMatch(/curl -s -o \/dev\/null -w '%\{http_code\}'/);
  });

  it("never appends a second 000 to curl's own status code", () => {
    const body = waitReady();
    expect(body).not.toContain("|| echo 000");
    expect(body).toMatch(/2>\/dev\/null \|\| true/);
  });

  it("still requires the exact commit stamp before the switch", () => {
    const body = waitReady();
    expect(body).toContain("/__commit.txt");
    expect(body).toContain('if [ "$commit" = "$tag" ]');
  });
});
