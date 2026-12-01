import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

// REEA-1550 — deploy run 46689306390 (head 5f49f66) switched the proxy to the
// new build and then auto-reverted 5 s later because verify.sh step 5 matched
// `/etc/reemco/NOTES.md.bak-1539` with its `*.bak-*` glob and failed the whole
// post-switch verify. A notes compaction backup is not a stale ENV copy; the
// deploy was refused for a non-secret reason (production stayed on 570cb37).
//
// The glob is now env-only (`*.env.bak-*`) and lives in
// infra/scripts/secrets-hygiene.sh. This test runs the REAL script against temp
// fixtures, so a future edit cannot silently (a) start failing on a
// NOTES.md.bak-* again or (b) stop failing on a real app.env.bak-*.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const scriptPath = path.join(repoRoot, "infra", "scripts", "secrets-hygiene.sh");

const dirs: string[] = [];

function fixture(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "reemco-secrets-hygiene-"));
  dirs.push(dir);
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), body);
  }
  return dir;
}

function run(dir: string) {
  return spawnSync("bash", [scriptPath, dir], { encoding: "utf8" });
}

const CLEAN_RELEASE_ENV = [
  "REEMCO_SITE_ADDRESS=https://ns539626.ip-14472.net",
  "REDIS_URL=redis://reemco-redis-1:6379",
  "",
].join("\n");

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe("infra/scripts/secrets-hygiene.sh (REEA-1550)", () => {
  it("passes on a clean /etc/reemco fixture", () => {
    const result = run(fixture({ "release.env": CLEAN_RELEASE_ENV }));
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("secrets hygiene OK");
  });

  it("ignores a NOTES.md.bak-* left by a notes compaction", () => {
    const result = run(
      fixture({
        "release.env": CLEAN_RELEASE_ENV,
        "NOTES.md": "# server notes\n",
        "NOTES.md.bak-1539": "# server notes (old)\n",
      }),
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("secrets hygiene OK");
    // Reported as an advisory naming the right home, but never a FAIL.
    expect(result.stdout).toContain("NOTES.md.bak-1539");
    expect(result.stdout).toContain("/var/backups/reemco/");
    expect(result.stderr).not.toContain("FAIL");
  });

  it("still fails closed on a stale app.env.bak-*", () => {
    const result = run(
      fixture({
        "release.env": CLEAN_RELEASE_ENV,
        "app.env": "REDIS_URL=redis://reemco-redis-1:6379\n",
        "app.env.bak-1550": "KV_REST_API_TOKEN=old\n",
      }),
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("stale env backups present");
    expect(result.stderr).toContain("app.env.bak-1550");
  });

  it("fails closed on any *.env.bak-* convention (release.env copy)", () => {
    const result = run(
      fixture({
        "release.env": CLEAN_RELEASE_ENV,
        "release.env.bak-1542": CLEAN_RELEASE_ENV,
      }),
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("release.env.bak-1542");
  });

  it("still fails closed on a dead REEMCO_KV_TOKEN line", () => {
    const result = run(
      fixture({
        "release.env": `${CLEAN_RELEASE_ENV}REEMCO_KV_TOKEN=dead\n`,
      }),
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("dead REEMCO_KV_TOKEN");
  });

  it("skips (exit 0) when release.env is absent", () => {
    const result = run(fixture({ "NOTES.md": "# server notes\n" }));
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("skipped");
  });
});
