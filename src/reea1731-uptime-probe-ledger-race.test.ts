/**
 * REEA-1731 — the uptime probe must not overwrite a served head it raced.
 *
 * The defect: a deploy switch that landed inside an uptime-probe run wrote the
 * exact `served` ledger row for the NEW stamp, but the probe (which resolves the
 * slot from image-tag.env, rewritten by deploy.sh only after verify) still saw
 * the OLD slot and appended an `observed` row for the PRE-switch stamp on top of
 * it. verify.sh check 6 then read that observed row as the head and deploy.sh
 * auto-reverted a healthy deploy (run 47542642083, 16:40Z).
 *
 * The rule pinned here, against the REAL probe and the REAL ledger writer:
 *   - a ledger head whose served_at is newer than this probe run's start is the
 *     deploy's own transition -> NO observed row is appended;
 *   - a head older than the run start (or one with a missing/malformed
 *     served_at) is still an out-of-band change -> the observed row IS appended
 *     and surfaced, so a manual image swap/restore is never hidden.
 */
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const uptimeProbe = path.join(repoRoot, "infra", "scripts", "uptime-probe.sh");
const deployLedger = path.join(repoRoot, "infra", "scripts", "deploy-ledger.sh");

const dirs: string[] = [];
const servers: Array<ReturnType<typeof spawn>> = [];

function fixtureDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "reemco-uptime-race-"));
  dirs.push(dir);
  return dir;
}

/**
 * deploy-ledger.sh is committed 0644 and the deploy path installs it +x; the
 * probe refuses to use a non-executable writer, so the fixture carries a +x
 * copy of the real script.
 */
function ledgerCopy(dir: string): string {
  const dest = path.join(dir, "deploy-ledger.sh");
  copyFileSync(deployLedger, dest);
  chmodSync(dest, 0o755);
  return dest;
}

/** The stamp the probe will observe on its loopback slot (the PRE-switch build). */
const OLD_SHA = "a".repeat(40);
/** The stamp the deploy path recorded while the probe was running. */
const NEW_SHA = "b".repeat(40);

/** Start a throwaway app stand-in answering /api/health and /__commit.txt. */
function startApp(commitSha: string): Promise<string> {
  const code = `
    const http = require("http");
    const sha = ${JSON.stringify(commitSha)};
    const s = http.createServer((req, res) => {
      if (req.url === "/api/health") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, build: sha.slice(0, 12) }));
      } else if (req.url === "/__commit.txt") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end(sha + "\\n");
      } else {
        res.writeHead(404); res.end();
      }
    });
    s.listen(0, "127.0.0.1", () => console.log("PORT=" + s.address().port));
  `;
  const child = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "inherit"] });
  servers.push(child);
  return new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error("app stand-in did not start")), 5000);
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

function seedLedger(dir: string, entries: Array<Record<string, unknown>>): void {
  writeFileSync(
    path.join(dir, "deploys.json"),
    JSON.stringify({ version: 1, retention_max_entries: 50, entries }),
    "utf8",
  );
}

function readLedger(dir: string): {
  entries: Array<{ stamp: string; served_at: string; mode: string; event: string; run_id: string }>;
} {
  return JSON.parse(readFileSync(path.join(dir, "deploys.json"), "utf8")) as {
    entries: Array<{ stamp: string; served_at: string; mode: string; event: string; run_id: string }>;
  };
}

function runProbe(dir: string, base: string): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync("bash", [uptimeProbe], {
    encoding: "utf8",
    env: {
      ...process.env,
      UPTIME_HEALTH_URL: `${base}/api/health`,
      UPTIME_COMMIT_URL: `${base}/__commit.txt`,
      UPTIME_RECORD: path.join(dir, "uptime.jsonl"),
      UPTIME_ALERTS: path.join(dir, "uptime-alerts.log"),
      UPTIME_LATENCY_RECORD: path.join(dir, "latency.jsonl"),
      UPTIME_LEDGER_DIR: dir,
      UPTIME_DEPLOY_LEDGER: ledgerCopy(dir),
      UPTIME_TIMEOUT_S: "5",
      REEMCO_DEPLOY_LEDGER_FILE: path.join(dir, "deploys.json"),
    },
  });
  return { status: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
}

/** Same format deploy-ledger.sh writes (`date -u +%FT%TZ`), N seconds from now. */
function isoFromNow(offsetSeconds: number): string {
  return new Date(Date.now() + offsetSeconds * 1000)
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
}

afterAll(() => {
  for (const child of servers) child.kill("SIGKILL");
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe("REEA-1731 uptime-probe deploy-ledger race", () => {
  it("does not append an observed row for a served head written after the run started", async () => {
    const dir = fixtureDir();
    // Simulate the deploy-path write that landed mid-run (16:40:25Z vs 16:40:22Z
    // probe start): the head row's served_at is AFTER the probe run start.
    seedLedger(dir, [
      {
        stamp: NEW_SHA,
        served_at: isoFromNow(60),
        slot: "app",
        mode: "deploy",
        event: "served",
        run_id: "47542642083",
        previous_stamp: OLD_SHA,
      },
    ]);
    const base = await startApp(OLD_SHA);

    const run = runProbe(dir, base);
    expect(run.status).toBe(0);

    const ledger = readLedger(dir);
    // No observed row: the deploy's exact served row stays the head, so
    // verify.sh check 6 would read NEW_SHA and the deploy verifies green.
    expect(ledger.entries).toHaveLength(1);
    expect(ledger.entries[0].stamp).toBe(NEW_SHA);
    expect(ledger.entries[0].event).toBe("served");
    expect(ledger.entries[0].run_id).toBe("47542642083");
    expect(run.stderr).toContain("skipping observed row");
    // The probe still recorded the availability line for the pre-switch slot.
    const record = readFileSync(path.join(dir, "uptime.jsonl"), "utf8").trim();
    expect(JSON.parse(record)).toMatchObject({ commit_sha: OLD_SHA, ok: true });
  });

  it("still appends the observed row for a genuine out-of-band head change", async () => {
    const dir = fixtureDir();
    // A manual image swap/restore does NOT write the ledger, so the newest row
    // predates this run: the probe must reconcile it and surface the change.
    seedLedger(dir, [
      {
        stamp: NEW_SHA,
        served_at: "2020-01-01T00:00:00Z",
        slot: "app",
        mode: "deploy",
        event: "served",
        run_id: "40000000000",
        previous_stamp: null,
      },
    ]);
    const base = await startApp(OLD_SHA);

    const run = runProbe(dir, base);
    expect(run.status).toBe(0);

    const ledger = readLedger(dir);
    expect(ledger.entries).toHaveLength(2);
    expect(ledger.entries[0]).toMatchObject({
      stamp: OLD_SHA,
      mode: "observed",
      event: "observed",
      run_id: "uptime-probe",
    });
    expect(ledger.entries[1].stamp).toBe(NEW_SHA);
  });

  it("stays conservative when served_at is missing or malformed", async () => {
    for (const servedAt of [null, "not-a-timestamp"]) {
      const dir = fixtureDir();
      seedLedger(dir, [
        {
          stamp: NEW_SHA,
          served_at: servedAt,
          slot: "app",
          mode: "deploy",
          event: "served",
          run_id: "40000000000",
          previous_stamp: null,
        },
      ]);
      const base = await startApp(OLD_SHA);

      const run = runProbe(dir, base);
      expect(run.status).toBe(0);
      const ledger = readLedger(dir);
      // A head we cannot date must not silently swallow a manual change.
      expect(ledger.entries[0]).toMatchObject({ stamp: OLD_SHA, event: "observed" });
      // deploy-ledger.sh drops an undated row on append (its own validation),
      // so only the malformed STRING row is retained beside the observed one.
      if (typeof servedAt === "string") {
        expect(ledger.entries).toHaveLength(2);
      } else {
        expect(ledger.entries).toHaveLength(1);
      }
    }
  });

  it("is a no-op when the ledger head already equals the probed stamp", async () => {
    const dir = fixtureDir();
    seedLedger(dir, [
      {
        stamp: OLD_SHA,
        served_at: isoFromNow(-600),
        slot: "app",
        mode: "deploy",
        event: "served",
        run_id: "40000000000",
        previous_stamp: null,
      },
    ]);
    const base = await startApp(OLD_SHA);

    const run = runProbe(dir, base);
    expect(run.status).toBe(0);
    expect(readLedger(dir).entries).toHaveLength(1);
  });
});
