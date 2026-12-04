/**
 * REEA-1690 — serve-window hygiene pins.
 *
 * The defect: the served head moved 17 times in 3 h 45 m on 2026-12-04 (five
 * rollbacks) and every flip carried a shopper-surface 503 window, while a
 * report/QA gate read was pinned to a stamp that moved underneath it. The fix
 * has three parts, all pinned here against the REAL scripts and the REAL
 * payload builder:
 *
 *   1. the gate-read pin hold (`qa-window.sh pin-*` + deploy.sh pin_guard);
 *   2. the 10-request before/after shopper-surface probe (`serve-probe.sh`),
 *      with a non-200 blocking the flip or forcing a rollback;
 *   3. the published churn read (`/api/deploys.serve_churn`) and the 2-serve
 *      per-hour cap.
 *
 * A future edit that turns any of these back into prose must fail this file.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { buildDeployProvenance } from "@/lib/deploy-ledger";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const qaWindow = path.join(repoRoot, "infra", "scripts", "qa-window.sh");
const serveProbe = path.join(repoRoot, "infra", "scripts", "serve-probe.sh");
const deployScript = path.join(repoRoot, "infra", "scripts", "deploy.sh");
const workflow = path.join(repoRoot, ".github", "workflows", "deploy-selfhosted.yml");

const dirs: string[] = [];
const servers: Array<ReturnType<typeof spawn>> = [];

function fixtureDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "reemco-serve-window-"));
  dirs.push(dir);
  return dir;
}

function runQa(dir: string, args: string[]): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync("bash", [qaWindow, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      REEMCO_DEPLOY_LEDGER_DIR: dir,
      REEMCO_QA_WINDOW_LOCK: path.join(dir, "qa-window.lock"),
    },
  });
  return { status: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
}

/** Start a throwaway HTTP server; resolves with its base URL. */
function startServer(status: number, body: string): Promise<string> {
  const code = `
    const http = require("http");
    const s = http.createServer((req, res) => { res.writeHead(${status}); res.end(${JSON.stringify(body)}); });
    s.listen(0, "127.0.0.1", () => console.log("PORT=" + s.address().port));
  `;
  const child = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "inherit"] });
  servers.push(child);
  return new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error("server did not start")), 5000);
    child.stdout.on("data", (chunk) => {
      buf += chunk.toString();
      const m = buf.match(/PORT=(\d+)/);
      if (m) {
        clearTimeout(timer);
        resolve(`http://127.0.0.1:${m[1]}`);
      }
    });
    child.on("error", reject);
  });
}

function runProbe(
  dir: string,
  base: string,
  args: string[] = [],
): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync(
    "bash",
    [serveProbe, "run", "--tag", "a".repeat(40), "--phase", "post", "--base", base, ...args],
    {
      encoding: "utf8",
      env: { ...process.env, REEMCO_DEPLOY_LEDGER_DIR: dir },
    },
  );
  return { status: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
}

afterAll(() => {
  for (const child of servers) child.kill("SIGKILL");
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const PINNED = "b".repeat(40);
const INCOMING = "c".repeat(40);

describe("REEA-1690 gate-read pin", () => {
  it("opens on a named stamp, holds a refused pickup, and closes cleanly", () => {
    const dir = fixtureDir();
    const opened = runQa(dir, [
      "pin-open",
      "--ticket",
      "REEA-1675",
      "--stamp",
      PINNED,
      "--no-attest",
      "--note",
      "report v17 gate read",
    ]);
    expect(opened.status).toBe(0);
    expect(opened.stdout).toContain("OPENED gate-read pin");

    const status = JSON.parse(runQa(dir, ["pin-status"]).stdout) as Record<string, unknown>;
    expect(status.state).toBe("open");
    expect(status.stale).toBe(false);
    expect((status.current as Record<string, unknown>).stamp).toBe(PINNED);
    expect((status.current as Record<string, unknown>).ticket).toBe("REEA-1675");
    expect(runQa(dir, ["pin-is-open"]).status).toBe(0);

    // A refused pickup must be a ledger row, not prose.
    const held = runQa(dir, [
      "pin-hold",
      "--incoming",
      INCOMING,
      "--run-id",
      "123",
      "--reason",
      "deploy refused by gate-read pin",
    ]);
    expect(held.status).toBe(0);
    const heldStatus = JSON.parse(runQa(dir, ["pin-status"]).stdout) as {
      current: { holds: Array<Record<string, unknown>> };
    };
    expect(heldStatus.current.holds).toHaveLength(1);
    expect(heldStatus.current.holds[0].incoming).toBe(INCOMING);

    const closed = runQa(dir, ["pin-close", "--no-attest", "--note", "read published"]);
    expect(closed.status).toBe(0);
    const closedStatus = JSON.parse(runQa(dir, ["pin-status"]).stdout) as {
      state: string;
      closed: { violated: boolean };
    };
    expect(closedStatus.state).toBe("closed");
    expect(closedStatus.closed.violated).toBe(false);
    expect(runQa(dir, ["pin-is-open"]).status).toBe(1);
  });

  it("records a violated pin (exit 1) when the served head moved during the read", async () => {
    const dir = fixtureDir();
    const served = "d".repeat(40);
    const base = await startServer(200, served);
    const opened = runQa(dir, [
      "pin-open",
      "--ticket",
      "REEA-1675",
      "--stamp",
      PINNED,
      "--attest-url",
      base,
    ]);
    // pin-open refuses to pin a stamp that is not the served head.
    expect(opened.status).not.toBe(0);
    expect(opened.stderr).toContain("is not the served head");

    // Pin the actual served head, then let the head move before the close.
    const okOpen = runQa(dir, ["pin-open", "--ticket", "REEA-1675", "--stamp", served, "--attest-url", base]);
    expect(okOpen.status).toBe(0);
    const moved = await startServer(200, INCOMING);
    const closed = runQa(dir, ["pin-close", "--attest-url", moved, "--note", "read published"]);
    expect(closed.status).toBe(1);
    expect(closed.stderr).toContain("VIOLATED");
    const status = JSON.parse(runQa(dir, ["pin-status"]).stdout) as {
      state: string;
      closed: { violated: boolean; close_attestation: { commit_txt: string } };
    };
    expect(status.state).toBe("closed");
    expect(status.closed.violated).toBe(true);
    expect(status.closed.close_attestation.commit_txt).toBe(INCOMING);
  });

  it("treats an expired pin as STALE so it can never wedge the queue", () => {
    const dir = fixtureDir();
    runQa(dir, ["pin-open", "--ticket", "REEA-1675", "--stamp", PINNED, "--no-attest", "--ttl-minutes", "1"]);
    const file = path.join(dir, "gate-read-pin.json");
    const doc = JSON.parse(readFileSync(file, "utf8")) as {
      current: { expires_at: string };
    };
    doc.current.expires_at = "2020-01-01T00:00:00Z";
    writeFileSync(file, JSON.stringify(doc));
    expect(runQa(dir, ["pin-is-open"]).status).toBe(1);
    const swept = runQa(dir, ["pin-sweep"]);
    expect(swept.status).toBe(0);
    // sweep prints a human line then the JSON status (same as freeze-sweep).
    const json = swept.stdout.trim().split("\n").filter((l) => l.startsWith("{")).pop() as string;
    expect((JSON.parse(json) as { state: string }).state).toBe("closed");
  });
});

describe("REEA-1690 serve-flip probe", () => {
  it("passes when every shopper-surface request answers 200 and writes the ledger row", async () => {
    const dir = fixtureDir();
    const base = await startServer(200, "ok");
    const res = runProbe(dir, base, ["--requests", "2", "--window-seconds", "0"]);
    expect(res.status).toBe(0);
    const row = JSON.parse(res.stdout.trim().split("\n").pop() as string) as Record<string, unknown>;
    expect(row.phase).toBe("post");
    expect(row.requests).toBe(2);
    expect(row.non_200).toBe(0);
    expect(row.pass).toBe(true);
    expect(row.threshold).toBe(0);

    const doc = JSON.parse(readFileSync(path.join(dir, "serve-probe.json"), "utf8")) as {
      last: Record<string, unknown>;
    };
    expect(doc.last.pass).toBe(true);
    expect(doc.last.stamp).toBe("a".repeat(40));
  });

  it("fails (exit 1) on any non-200 and records the observed codes", async () => {
    const dir = fixtureDir();
    const base = await startServer(503, "down");
    const res = runProbe(dir, base, ["--requests", "2", "--window-seconds", "0"]);
    expect(res.status).toBe(1);
    const row = JSON.parse(res.stdout.trim().split("\n").pop() as string) as {
      pass: boolean;
      non_200: number;
      results: Array<{ code: number }>;
    };
    expect(row.pass).toBe(false);
    expect(row.non_200).toBe(2);
    expect(row.results.every((r) => r.code === 503)).toBe(true);
  });
});

describe("REEA-1690 published churn (/api/deploys)", () => {
  const now = Date.parse("2026-12-04T10:00:00Z");
  const stamp = "e".repeat(40);

  function writeLedger(dir: string, minutesAgo: number[], event = "served"): void {
    const entries = minutesAgo.map((m, i) => ({
      stamp: String(i % 10).repeat(40),
      served_at: new Date(now - m * 60_000).toISOString().replace(/\.\d+Z$/, "Z"),
      slot: i % 2 === 0 ? "app" : "app_green",
      mode: "deploy",
      event,
      run_id: "run",
      previous_stamp: null,
    }));
    writeFileSync(
      path.join(dir, "deploys.json"),
      JSON.stringify({ version: 1, updated_at: new Date(now).toISOString(), entries }),
    );
  }

  it("defers on a live pin and publishes the cap + last probe", () => {
    const dir = fixtureDir();
    writeLedger(dir, [50, 40, 10]);
    writeFileSync(
      path.join(dir, "gate-read-pin.json"),
      JSON.stringify({
        version: 1,
        current: {
          state: "open",
          ticket: "REEA-1675",
          stamp,
          owner: "devops",
          opened_at: "2026-12-04T09:30:00Z",
          expires_at: "2026-12-04T11:30:00Z",
          ttl_minutes: 120,
          note: null,
          holds: [],
        },
        pins: [],
      }),
    );
    writeFileSync(
      path.join(dir, "serve-probe.json"),
      JSON.stringify({
        version: 1,
        last: {
          phase: "post",
          stamp,
          ran_at: "2026-12-04T09:45:00Z",
          base: "https://ns539626.ip-144-217-72.net",
          requests: 10,
          window_seconds: 60,
          non_200: 1,
          threshold: 0,
          pass: false,
          results: [{ path: "/", code: 200 }, { path: "/results?q=airpods", code: 503 }],
        },
        probes: [],
      }),
    );

    const payload = buildDeployProvenance({
      path: path.join(dir, "deploys.json"),
      qaWindowPath: path.join(dir, "qa-window.json"),
      attemptPath: path.join(dir, "last-attempt.json"),
      servedStamp: stamp,
      now,
    });

    expect(payload.deploy_gate.action).toBe("defer");
    expect(payload.deploy_gate.reason).toContain("gate-read pin");
    expect(payload.gate_read_pin.state).toBe("open");
    expect(payload.serve_churn.serve_events).toBe(3);
    expect(payload.serve_churn.cap).toBe(2);
    expect(payload.serve_churn.cap_exceeded).toBe(true);
    expect(payload.serve_churn.last_probe?.pass).toBe(false);
    expect(payload.serve_churn.last_probe?.non_200).toBe(1);
    expect(payload.methodology.cadence).toContain("serve_churn");
  });

  it("deploys when the trailing hour has fewer than two flips and no pin", () => {
    const dir = fixtureDir();
    writeLedger(dir, [30, 120]); // one inside the hour, one outside
    const payload = buildDeployProvenance({
      path: path.join(dir, "deploys.json"),
      qaWindowPath: path.join(dir, "qa-window.json"),
      attemptPath: path.join(dir, "last-attempt.json"),
      servedStamp: stamp,
      now,
    });
    expect(payload.serve_churn.serve_events).toBe(1);
    expect(payload.serve_churn.cap_exceeded).toBe(false);
    expect(payload.deploy_gate.action).toBe("deploy");
    expect(payload.gate_read_pin.state).toBe("closed");
    expect(payload.serve_churn.probe_status).toBe("missing");
  });
});

describe("REEA-1690 deploy path wiring", () => {
  const deploy = readFileSync(deployScript, "utf8");
  const wf = readFileSync(workflow, "utf8");

  it("gates the flip on the before/after probe and rolls back on a post-flip failure", () => {
    expect(deploy).toContain("pin_guard \"$outgoing\" \"$incoming\"");
    expect(deploy).toContain("serve_rate_guard \"$outgoing\" \"$incoming\"");
    expect(deploy).toContain('serve_probe pre "$TAG"');
    expect(deploy).toContain('serve_probe post "$TAG" "$SITE"');
    // A failed post-flip probe must switch back, not just log.
    const post = deploy.slice(deploy.indexOf('serve_probe post'));
    expect(post).toContain('switch_upstream "$ACTIVE"');
    expect(post).toContain('"reverted" "$TAG"');
  });

  it("ships the probe writer, defers in CI on the pin, and treats a host exit 3 as a deferral", () => {
    expect(wf).toContain("infra/scripts/serve-probe.sh");
    expect(wf).toContain(".gate_read_pin.state");
    expect(wf).toContain("pin-hold");
    expect(wf).toContain("force_cadence");
    // AC-3 cap is computed in CI too, so the run that ships it cannot hit the
    // host guard and turn a deferral into a red deploy job.
    expect(wf).toContain("serve-rate cap (REEA-1690)");
    expect(wf).toContain('if [ "$RC" = "3" ]');
    expect(wf).toContain("steps.deploy.outputs.deferred != 'true'");
  });
});
