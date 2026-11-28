/**
 * REEA-1302 — latency tripwire (read side).
 *
 * The defect this fixes: QA was grading first-card p75 on a box whose own
 * control-plane latency swung 6x, with nothing recording whether the box was
 * degraded at measurement time. The 10-minute on-box probe now computes a
 * rolling p75 for `/__commit.txt` (host/control-plane) and `/api/health`
 * (a full funnel walk, budgeted separately) and writes the result to
 * `latency.json` in the durable ledger volume.
 *
 * This module reads that file for `GET /api/deploys`, so a QA pass can quote
 * the latency budget state it measured against alongside `current.served_since`.
 * It is a pure read: no per-query or per-user storage, no writes, no limiter
 * increment.
 *
 * The `breach` flag is RECOMPUTED from the per-route verdicts, never trusted
 * from the file: a malformed or stale writer must not be able to publish
 * "ok" over a p75 that exceeds its budget.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** File name inside the mounted ledger volume. */
export const LATENCY_TRIPWIRE_FILE_NAME = "latency.json";

/** Container mount point of the durable ledger volume (compose.prod.yml). */
export const LATENCY_TRIPWIRE_DEFAULT_DIR = "/data/ledger";

/** Env override so a local run / test can point at its own directory. */
export const LATENCY_TRIPWIRE_DIR_ENV = "REEMCO_DEPLOY_LEDGER_DIR";

/** Minimum rolling-window samples before a verdict is meaningful. */
export const LATENCY_TRIPWIRE_MIN_SAMPLES = 6;

export type LatencyTripwireStatus = "ok" | "missing" | "unreadable";
export type LatencyRouteVerdict = "ok" | "breach" | "insufficient";

export interface LatencyRouteReading {
  samples: number;
  p50_s: number | null;
  p75_s: number | null;
  budget_s: number | null;
  verdict: LatencyRouteVerdict;
}

export interface LatencyTripwireState {
  status: LatencyTripwireStatus;
  /** Absolute path the reader looked at (safe to publish: no secrets). */
  path: string;
  generated_at: string | null;
  /** Age of the reading in seconds, or null when there is no valid timestamp. */
  age_seconds: number | null;
  window: {
    samples: number | null;
    max_samples: number | null;
    min_samples: number;
  };
  /** `/__commit.txt` — static file served by the app process. */
  static: LatencyRouteReading | null;
  /** `/api/health` — full funnel walk; budgeted far wider than the static file. */
  health: LatencyRouteReading | null;
  /** True when either route's p75 exceeds its recorded budget. */
  breach: boolean;
  methodology: {
    probe: string;
    cadence: string;
    budget: string;
    read: string;
  };
}

export function latencyTripwirePath(env: Record<string, string | undefined> = process.env): string {
  const dir = (env[LATENCY_TRIPWIRE_DIR_ENV] || LATENCY_TRIPWIRE_DEFAULT_DIR).trim();
  return join(dir, LATENCY_TRIPWIRE_FILE_NAME);
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function int(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

function routeReading(raw: unknown): LatencyRouteReading | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const samples = int(row.samples);
  const p75 = num(row.p75_s);
  const budget = num(row.budget_s);
  if (samples === null || p75 === null || budget === null) return null;
  const declared = row.verdict;
  const verdict: LatencyRouteVerdict =
    samples < LATENCY_TRIPWIRE_MIN_SAMPLES
      ? "insufficient"
      : p75 > budget
        ? "breach"
        : declared === "breach"
          ? "breach"
          : "ok";
  return {
    samples,
    p50_s: num(row.p50_s),
    p75_s: p75,
    budget_s: budget,
    verdict,
  };
}

/**
 * Read and validate the published latency line. Never throws: a missing or
 * unparseable file is a status, so the route can say "no line yet" instead of
 * a 500 or, worse, a silent "ok".
 */
export function readLatencyTripwire(opts: { path?: string; now?: number } = {}): LatencyTripwireState {
  const path = opts.path ?? latencyTripwirePath();
  const now = opts.now ?? Date.now();
  const base = {
    path,
    generated_at: null as string | null,
    age_seconds: null as number | null,
    window: {
      samples: null as number | null,
      max_samples: null as number | null,
      min_samples: LATENCY_TRIPWIRE_MIN_SAMPLES,
    },
    static: null as LatencyRouteReading | null,
    health: null as LatencyRouteReading | null,
    breach: false,
    methodology: {
      probe: "infra/scripts/uptime-probe.sh — loopback GET of /__commit.txt and /api/health",
      cadence: "every 10 minutes (reemco-uptime.timer)",
      budget:
        "rolling 2 h p75 over successful 200 responses: /__commit.txt <= 0.5 s, /api/health <= 20 s (a funnel walk, not a host metric)",
      read:
        "Recomputed here from the per-route p75 and budget; a published 'ok' cannot hide a p75 above its budget. `status: missing` means no probe line has been written yet — never read that as healthy.",
    },
  };

  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return { ...base, status: "missing" };
  }
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { ...base, status: "unreadable" };
  }
  if (!doc || typeof doc !== "object") return { ...base, status: "unreadable" };
  const record = doc as Record<string, unknown>;
  const staticReading = routeReading(record.static);
  const healthReading = routeReading(record.health);
  if (!staticReading || !healthReading) return { ...base, status: "unreadable" };

  const generatedAt = typeof record.generated_at === "string" ? record.generated_at.trim() : null;
  const generatedValid =
    generatedAt !== null && ISO_RE.test(generatedAt) && !Number.isNaN(Date.parse(generatedAt));
  const windowRaw = record.window;
  const window = windowRaw && typeof windowRaw === "object" ? (windowRaw as Record<string, unknown>) : {};

  return {
    ...base,
    status: "ok",
    generated_at: generatedValid ? generatedAt : null,
    age_seconds: generatedValid ? Math.max(0, Math.floor((now - Date.parse(generatedAt as string)) / 1000)) : null,
    window: {
      samples: int(window.samples),
      max_samples: int(window.max_samples),
      min_samples: LATENCY_TRIPWIRE_MIN_SAMPLES,
    },
    static: staticReading,
    health: healthReading,
    breach: staticReading.verdict === "breach" || healthReading.verdict === "breach",
  };
}
