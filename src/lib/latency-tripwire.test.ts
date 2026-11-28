/**
 * REEA-1302 — latency tripwire pins.
 *
 * The ticket's Done bar is "a monitoring line that alerts on regression, so a
 * degraded box can never again silently poison a QA verdict". These pins hold
 * the read side: a published line is only trustworthy when the breach flag is
 * recomputed from p75 vs budget (never trusted from the file), a short window
 * is "insufficient" rather than "ok", and a missing/unparseable file is a
 * status instead of a 500 or a silent green.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  LATENCY_TRIPWIRE_MIN_SAMPLES,
  readLatencyTripwire,
} from "@/lib/latency-tripwire";

const repoRoot = join(fileURLToPath(new URL("../..", import.meta.url)));
const read = (rel: string) => readFileSync(join(repoRoot, rel), "utf8");

const dirs: string[] = [];
function tripwireDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "reemco-test-latency-"));
  dirs.push(dir);
  return dir;
}
function writeTripwire(dir: string, doc: unknown): string {
  const path = join(dir, "latency.json");
  writeFileSync(path, typeof doc === "string" ? doc : JSON.stringify(doc), "utf8");
  return path;
}
function line(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    generated_at: "2026-11-28T17:40:00Z",
    source: "infra/scripts/uptime-probe.sh",
    window: { samples: 12, max_samples: 12, min_samples: LATENCY_TRIPWIRE_MIN_SAMPLES },
    static: { samples: 12, p50_s: 0.005, p75_s: 0.026, budget_s: 0.5, verdict: "ok" },
    health: { samples: 12, p50_s: 4.2, p75_s: 4.9, budget_s: 20, verdict: "ok" },
    breach: false,
    ...overrides,
  };
}

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe("REEA-1302 latency tripwire read", () => {
  it("reads a healthy line and computes its age", () => {
    const path = writeTripwire(tripwireDir(), line());
    const state = readLatencyTripwire({ path, now: Date.parse("2026-11-28T17:50:00Z") });
    expect(state.status).toBe("ok");
    expect(state.breach).toBe(false);
    expect(state.age_seconds).toBe(600);
    expect(state.static?.p75_s).toBeCloseTo(0.026);
    expect(state.static?.verdict).toBe("ok");
    expect(state.health?.verdict).toBe("ok");
  });

  it("recomputes a breach from p75 vs budget even when the file claims ok", () => {
    const path = writeTripwire(
      tripwireDir(),
      line({
        static: { samples: 12, p50_s: 0.4, p75_s: 0.9, budget_s: 0.5, verdict: "ok" },
        breach: false,
      }),
    );
    const state = readLatencyTripwire({ path });
    expect(state.static?.verdict).toBe("breach");
    expect(state.breach).toBe(true);
  });

  it("treats a short window as insufficient, never as healthy", () => {
    const path = writeTripwire(
      tripwireDir(),
      line({
        window: { samples: 4, max_samples: 12, min_samples: LATENCY_TRIPWIRE_MIN_SAMPLES },
        static: { samples: 4, p50_s: 0.004, p75_s: 0.006, budget_s: 0.5, verdict: "ok" },
        health: { samples: 4, p50_s: 2, p75_s: 3, budget_s: 20, verdict: "ok" },
      }),
    );
    const state = readLatencyTripwire({ path });
    expect(state.status).toBe("ok");
    expect(state.static?.verdict).toBe("insufficient");
    expect(state.health?.verdict).toBe("insufficient");
    expect(state.breach).toBe(false);
  });

  it("reports a missing line as a status, not a green verdict", () => {
    const state = readLatencyTripwire({ path: join(tripwireDir(), "absent.json") });
    expect(state.status).toBe("missing");
    expect(state.breach).toBe(false);
    expect(state.static).toBeNull();
    expect(state.methodology.read).toContain("never read that as healthy");
  });

  it("reports malformed rows as unreadable instead of guessing", () => {
    const bad = writeTripwire(tripwireDir(), line({ static: { samples: 12, p75_s: "fast" } }));
    expect(readLatencyTripwire({ path: bad }).status).toBe("unreadable");
    const garbage = writeTripwire(tripwireDir(), "{not json");
    expect(readLatencyTripwire({ path: garbage }).status).toBe("unreadable");
  });
});

describe("REEA-1302 tripwire wiring", () => {
  const route = read("src/app/api/deploys/route.ts");
  const probe = read("infra/scripts/uptime-probe.sh");
  const uptime = read(".github/workflows/uptime.yml");

  it("publishes the latency line on the read-only deploy provenance route", () => {
    expect(route).toContain("readLatencyTripwire");
    expect(route).toContain("latency: readLatencyTripwire()");
  });

  it("budgets the static file far below the funnel-walk health route", () => {
    expect(probe).toContain("UPTIME_COMMIT_P75_BUDGET_S:-0.5");
    expect(probe).toContain("UPTIME_HEALTH_P75_BUDGET_S:-20");
    expect(probe).toContain("UPTIME_LATENCY_MIN_SAMPLES:-6");
    // Only 200s count: a refused switch or a capped 503 is availability, not latency.
    expect(probe).toContain('select(.commit_code==200)');
    expect(probe).toContain('select(.health_code==200)');
    expect(probe).toContain("LATENCY ALERT");
  });

  it("gives a latency breach the same human alert path as downtime", () => {
    expect(uptime).toContain("/api/deploys");
    expect(uptime).toContain("latency breach");
    expect(uptime).toContain("FAIL=\"$FAIL /api/deploys(latency");
  });
});
