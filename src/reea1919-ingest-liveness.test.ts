import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// REEA-1919 — a crash-looping ingest worker sat under green deploys because the
// deploy read `State.Running`, which Docker reports as true during restart
// back-off. `ingest-liveness.sh` answers the question the deploy actually needs
// (running, not unhealthy, no restart above the recorded baseline) and the
// checks below drive it against fake docker output.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(path.join(repoRoot, p), "utf8");

function harness() {
  const dir = mkdtempSync(path.join(tmpdir(), "reemco-liveness-"));
  const bin = path.join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(
    path.join(bin, "docker"),
    `#!/usr/bin/env bash
case "$1" in
  ps)
    [ -s "${dir}/no-container" ] && exit 0
    echo cid
    ;;
  inspect)
    case "$*" in
      *State.Running*) cat "${dir}/running" ;;
      *State.Health*) cat "${dir}/health" ;;
      *RestartCount*) cat "${dir}/count" ;;
      *StartedAt*) cat "${dir}/started" ;;
    esac
    ;;
esac
`,
  );
  chmodSync(path.join(bin, "docker"), 0o755);

  const set = (name: string, value: string) => writeFileSync(path.join(dir, name), value + "\n");
  const iso = (secondsAgo: number) => new Date(Date.now() - secondsAgo * 1000).toISOString();
  set("running", "true");
  set("health", "healthy");
  set("count", "1");
  set("started", iso(7200));

  const run = (baseline: string) => {
    const r = spawnSync("bash", [path.join(repoRoot, "infra/scripts/ingest-liveness.sh"), baseline], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
      encoding: "utf8",
    });
    return { status: r.status, out: `${r.stdout}${r.stderr}`.trim() };
  };
  return { dir, set, iso, run };
}

describe("REEA-1919 ingest liveness", () => {
  it("is ok for a healthy worker that has not restarted since the baseline", () => {
    const h = harness();
    const r = h.run("1");
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/^ok /);
  });

  it("flags a restart above the baseline while the container is still 'Running'", () => {
    const h = harness();
    h.set("count", "4");
    h.set("started", h.iso(20));
    const r = h.run("0");
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/^crashloop /);
    expect(r.out).toContain("restarts=4");
  });

  it("does not flag a restart that has been up for longer than the start window", () => {
    const h = harness();
    h.set("count", "4");
    h.set("started", h.iso(7200));
    const r = h.run("0");
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/^ok /);
  });

  it("has no delta verdict before a baseline exists", () => {
    const h = harness();
    h.set("count", "4");
    h.set("started", h.iso(20));
    const r = h.run("");
    expect(r.status).toBe(0);
  });

  it("fails an unhealthy container and a stopped one", () => {
    const unhealthy = harness();
    unhealthy.set("health", "unhealthy");
    const u = unhealthy.run("0");
    expect(u.status).toBe(1);
    expect(u.out).toMatch(/^unhealthy /);

    const stopped = harness();
    stopped.set("running", "false");
    const s = stopped.run("0");
    expect(s.status).toBe(1);
    expect(s.out).toMatch(/^not-running /);

    const gone = harness();
    writeFileSync(path.join(gone.dir, "no-container"), "x");
    const g = gone.run("0");
    expect(g.status).toBe(1);
    expect(g.out).toContain("no ingest container");
  });

  it("is wired into the deploy gate instead of State.Running", () => {
    const deploy = read("infra/scripts/deploy.sh");
    const fn = deploy.slice(
      deploy.indexOf("reconcile_ingest() {"),
      deploy.indexOf("# verify_ingest_started"),
    );
    expect(fn).toContain("/opt/reemco/scripts/ingest-liveness.sh");
    expect(fn).not.toContain("{{.State.Running}}");
    expect(fn).toContain("ingest worker is not alive");
    // The baseline is the third line of the worker state file.
    expect(fn).toContain('sed -n \'3p\' "$INGEST_SOURCE_FILE"');
    expect(fn).toContain("printf '%s\\n%s\\n%s\\n'");
  });

  it("gives the worker a real health signal and syncs the checker", () => {
    const compose = read("infra/compose.prod.yml");
    const ingest = compose.slice(compose.indexOf("\n  ingest:"), compose.indexOf("\n  proxy:"));
    expect(ingest).toContain("healthcheck:");
    expect(ingest).toContain("/data/ingest/heartbeat.json");
    expect(read(".github/workflows/deploy-selfhosted.yml")).toContain(
      "infra/scripts/ingest-liveness.sh",
    );
    expect(read("infra/ansible/playbook.yml")).toContain("scripts/ingest-liveness.sh");
  });
});
