import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

// REEA-1504 — the deploy path split is enforced by the path, not by memory.
//
// Decided by the CEO on 2026-12-06: the committing engineer pushes its own commit
// with its own lane credential (no DevOps pickup ticket); DevOps keeps the gate,
// the deploy lease, the freeze window, the QA pinning, the ledger and monitoring.
// That split is only safe if `scripts/push-main.sh` refuses a push while a LIVE
// head hold is open, because a push that lands mid-hold leaves origin/main ahead
// of the served `/__commit.txt` and trips the stamp-parity tripwire for nothing.
//
// These pins exercise the real scripts as subprocesses, exactly as a lane runs
// them:
//   * `scripts/push-main-gate.mjs` on fixtures of the public `/api/deploys`
//     payload (live window / freeze / pin -> exit 3; stale holds and the
//     serve-rate cap -> exit 0; unreadable -> exit 1);
//   * `scripts/push-main.sh --gate-check` (the probe lanes run before pushing);
//   * a normal push attempt in a throwaway repo with a live hold and NO
//     credential, proving the refusal happens before token resolution and
//     therefore does not degrade into a bundle handoff;
//   * the unchanged idempotency/fast-forward guarantees and the written rule in
//     AGENTS.md + infra/README.md.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const gateScript = path.join(repoRoot, "scripts", "push-main-gate.mjs");
const pushScript = path.join(repoRoot, "scripts", "push-main.sh");
const dirs: string[] = [];

function fixtureDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "reemco-push-gate-"));
  dirs.push(dir);
  return dir;
}

function fixture(name: string, payload: unknown): string {
  const file = path.join(fixtureDir(), `${name}.json`);
  writeFileSync(
    file,
    typeof payload === "string" ? payload : JSON.stringify(payload),
    "utf8",
  );
  return file;
}

function window(
  state: "open" | "closed",
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    state,
    stale: false,
    orphaned: false,
    orphaned_reason: null,
    current:
      state === "open"
        ? {
            ticket: "REEA-1580",
            stamp: "e493e52d4db6da52a80144f1bbc9b44ad67cb411",
            started_at: "2026-12-02T01:35:33Z",
            expires_at: "2026-12-02T05:35:33Z",
          }
        : null,
    ...overrides,
  };
}

function closed(): Record<string, unknown> {
  return { state: "closed", stale: false, orphaned: false, current: null };
}

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    qa_window: closed(),
    release_freeze: closed(),
    gate_read_pin: closed(),
    deploy_gate: { action: "deploy", deploy: true, defer: false },
    ...overrides,
  };
}

function runGate(file: string): {
  status: number | null;
  verdict: Record<string, unknown> | null;
  stderr: string;
} {
  const res = spawnSync("node", [gateScript], {
    encoding: "utf8",
    input: readFileSync(file, "utf8"),
  });
  let verdict: Record<string, unknown> | null = null;
  try {
    verdict = JSON.parse(res.stdout);
  } catch {
    verdict = null;
  }
  return { status: res.status, verdict, stderr: res.stderr };
}

function runGateCheck(file: string): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync("bash", [pushScript, "--gate-check"], {
    cwd: repoRoot,
    encoding: "utf8",
    env: { ...process.env, PUSH_MAIN_GATE_JSON: file },
  });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

function git(repo: string, ...args: string[]): string {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
}

function throwawayRepo(): string {
  const dir = fixtureDir();
  git(dir, "init", "-q");
  writeFileSync(path.join(dir, "f.txt"), "x\n", "utf8");
  git(dir, "add", "f.txt");
  git(
    dir,
    "-c",
    "user.email=test@example.com",
    "-c",
    "user.name=test",
    "commit",
    "-qm",
    "test commit",
  );
  // A public https origin (the script refuses anything else). It is never pushed
  // to: the gate refusal and the idempotency no-op both return before the push.
  git(dir, "remote", "add", "origin", "https://github.com/example/reea1504-fixture.git");
  return dir;
}

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe("REEA-1504 AC-2 — a live head hold refuses the push", () => {
  it("refuses a live QA pass window and names the lease and the release command", () => {
    const file = fixture("qa-window", payload({ qa_window: window("open") }));
    const result = runGate(file);
    expect(result.status).toBe(3);
    expect(result.verdict?.held).toBe(true);
    const holds = result.verdict?.holds as Array<Record<string, unknown>>;
    expect(holds).toHaveLength(1);
    expect(holds[0].kind).toBe("qa_window");
    expect(holds[0].ticket).toBe("REEA-1580");
    expect(holds[0].lease_until).toBe("2026-12-02T05:35:33Z");
    expect(String(result.verdict?.summary)).toContain("qa-window.sh close");
  });

  it("refuses a live release-candidate freeze", () => {
    const file = fixture(
      "freeze",
      payload({
        release_freeze: {
          state: "open",
          stale: false,
          current: {
            ticket: "REEA-1630",
            stamp: "329a2465f9b2e834f5eae4fc3190e3940f570e46",
            opened_at: "2026-12-03T21:32:35Z",
            expires_at: "2026-12-04T09:32:35Z",
          },
        },
      }),
    );
    const result = runGate(file);
    expect(result.status).toBe(3);
    const holds = result.verdict?.holds as Array<Record<string, unknown>>;
    expect(holds[0].kind).toBe("release_freeze");
    expect(holds[0].ticket).toBe("REEA-1630");
    expect(String(result.verdict?.summary)).toContain("freeze-close");
  });

  it("refuses a live gate-read pin", () => {
    const file = fixture(
      "pin",
      payload({
        gate_read_pin: {
          state: "open",
          stale: false,
          current: {
            ticket: "REEA-1690",
            stamp: "de574603aaaa",
            opened_at: "2026-12-04T10:00:00Z",
            expires_at: "2026-12-04T12:00:00Z",
          },
        },
      }),
    );
    const result = runGate(file);
    expect(result.status).toBe(3);
    const holds = result.verdict?.holds as Array<Record<string, unknown>>;
    expect(holds[0].kind).toBe("gate_read_pin");
    expect(String(result.verdict?.summary)).toContain("pin-close");
  });

  it("names every live hold when more than one is open", () => {
    const file = fixture(
      "two-holds",
      payload({
        qa_window: window("open"),
        release_freeze: {
          state: "open",
          stale: false,
          current: { ticket: "REEA-1630", stamp: "329a2465f9b2", expires_at: "2026-12-04T09:32:35Z" },
        },
      }),
    );
    const result = runGate(file);
    expect(result.status).toBe(3);
    expect((result.verdict?.holds as unknown[]).length).toBe(2);
  });

  it("a normal push attempt refuses before token resolution (no bundle handoff)", () => {
    const repo = throwawayRepo();
    const file = fixture("qa-window-refusal", payload({ qa_window: window("open") }));
    const res = spawnSync("bash", [pushScript], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, PUSH_MAIN_GATE_JSON: file, DEV_GITHUB_PAT: "" },
    });
    expect(res.status).toBe(3);
    expect(res.stdout).not.toContain("pickup request");
    expect(res.stderr).toContain("gate REFUSED");
    expect(res.stderr).toContain("qa_window on REEA-1580");
    expect(res.stderr).toContain("nothing pushed");
    expect(res.stderr).toContain("--allow-held");
  });
});

describe("REEA-1504 — a stale hold never refuses, and a push is not a head flip", () => {
  it("ignores an expired window, a terminal (orphaned) window and a stale freeze", () => {
    const file = fixture(
      "stale",
      payload({
        qa_window: window("open", {
          stale: true,
          orphaned: true,
          stale_reason: "expired",
          orphaned_reason: "ticket terminal",
        }),
        release_freeze: {
          state: "open",
          stale: true,
          stale_reason: "expired",
          current: { ticket: "REEA-1630", stamp: "329a2465f9b2" },
        },
      }),
    );
    const result = runGate(file);
    expect(result.status).toBe(0);
    expect(result.verdict?.held).toBe(false);
    expect((result.verdict?.stale as unknown[]).length).toBe(2);
  });

  it("does not refuse on the serve-rate cap defer (a push is not a head flip)", () => {
    const file = fixture(
      "serve-cap",
      payload({
        deploy_gate: {
          action: "defer",
          deploy: false,
          defer: true,
          reason: "3 serve event(s) in the trailing 60 min (cap 2)",
        },
      }),
    );
    const result = runGate(file);
    expect(result.status).toBe(0);
    expect(result.verdict?.held).toBe(false);
  });

  it("does not refuse on a batch-containment fail (the missing commit is often this push)", () => {
    const file = fixture(
      "containment-fail",
      payload({
        deploy_gate: {
          action: "fail",
          reason: "batch commit containment failed",
          missing_commits: ["deadbeef"],
        },
      }),
    );
    expect(runGate(file).status).toBe(0);
  });

  it("treats an unreadable payload as unreadable, not as held", () => {
    expect(runGate(fixture("html", "<html>502 Bad Gateway</html>")).status).toBe(1);
    expect(runGate(fixture("empty", "")).status).toBe(1);
  });
});

describe("REEA-1504 — the lane probe is honest about the gate", () => {
  it("--gate-check exits 3 and prints the refusal reason for a live window", () => {
    const file = fixture("check-held", payload({ qa_window: window("open") }));
    const res = runGateCheck(file);
    expect(res.status).toBe(3);
    expect(res.stderr).toContain("HELD");
    expect(res.stderr).toContain("REEA-1580");
    expect(JSON.parse(res.stdout).held).toBe(true);
  });

  it("--gate-check exits 0 when no live hold is open", () => {
    const res = runGateCheck(fixture("check-clear", payload()));
    expect(res.status).toBe(0);
    expect(res.stderr).toContain("CLEAR");
    expect(JSON.parse(res.stdout).held).toBe(false);
  });

  it("--gate-check exits 1 when the ledger cannot be read", () => {
    const res = runGateCheck(path.join(fixtureDir(), "missing.json"));
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("UNREADABLE");
  });
});

describe("REEA-1504 AC-3 — idempotency and the fast-forward guard are unchanged", () => {
  it("is still a no-op when origin/main already contains the commit, even during a hold", () => {
    const repo = throwawayRepo();
    git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
    const file = fixture("idempotent", payload({ qa_window: window("open") }));
    const res = spawnSync("bash", [pushScript], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, PUSH_MAIN_GATE_JSON: file, DEV_GITHUB_PAT: "" },
    });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("already contains");
  });

  it("still refuses a non-fast-forward with the same message and check", () => {
    const script = readFileSync(pushScript, "utf8");
    expect(script).toContain("git merge-base --is-ancestor \"$REMOTE\" \"$SHA\"");
    expect(script).toContain(
      "not a fast-forward: origin/main ($REMOTE) is not an ancestor of $SHA — rebase, do not force-push",
    );
    // The push is a plain fast-forward ref update, never `--force`.
    expect(script).toMatch(/push --quiet origin "\$SHA:refs\/heads\/main"/);
    expect(script).not.toMatch(/push --force/);
  });
});

describe("REEA-1504 AC-1 — the split is written where an agent will find it", () => {
  it("push-main.sh header states the split and the push gate", () => {
    const script = readFileSync(pushScript, "utf8");
    expect(script).toContain("DEPLOY PATH SPLIT");
    expect(script).toContain("COMMITTING ENGINEER pushes its own commit");
    expect(script).toContain("no DevOps pickup ticket is needed");
    expect(script).toContain("DevOps keeps the gate, the deploy lease, the freeze window");
    expect(script).toContain("THE PUSH GATE");
  });

  it("AGENTS.md encodes the rule, the refusal and the gate probe", () => {
    const agents = readFileSync(path.join(repoRoot, "AGENTS.md"), "utf8");
    expect(agents).toContain("## Deploy path split (REEA-1504)");
    expect(agents).toContain("refuses the push (exit 3, nothing");
    expect(agents).toContain("scripts/push-main.sh --gate-check");
    expect(agents).toContain("DevOps keeps the gate, the deploy lease, the freeze window");
  });

  it("infra/README.md records the push-side gate next to the deploy gate", () => {
    const readme = readFileSync(path.join(repoRoot, "infra", "README.md"), "utf8");
    expect(readme).toContain("**Push-side gate (REEA-1504)");
    expect(readme).toContain("exit 3, nothing pushed");
    expect(readme).toContain("src/push-main-gate.test.ts");
  });
});
