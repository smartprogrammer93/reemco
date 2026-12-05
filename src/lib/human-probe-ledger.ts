/**
 * REEA-1725 — the durable human-probe serve ledger.
 *
 * The REEA-1713 serve-level counters (`serve`, `zero`, `loc_en`, `loc_ar`,
 * `5xx`, `ttv:<surface>:<band>`) ride the same per-field atomic keys in the
 * shared Valkey as every other weekly counter: `metrics:weekly:v2:<week>:hpd:
 * <day>:<metric>`. That keyspace is 384 MB `allkeys-lru` and shared with the
 * 1 MiB page-body cache, so a rare human-probe counter key is exactly the kind
 * of cold key an eviction sweep drops. The session table survived because the
 * page-view beacons live in the separate 90-day event store; the serve-level
 * tables vanished because their keys were evicted, and the durable weekly
 * mirror could not restore them — it merges at WEEK granularity, so a week
 * that still held `searches` was treated as complete and its missing `hpd`
 * keys were never filled.
 *
 * This ledger is the fix: an aggregate-only, append-then-read high-water store
 * for the human-probe day/metric integers on the persistent `/data` volume,
 * written BEFORE the shared KV increment. That ordering is the safety
 * property: a delta is durable in the ledger before it can be lost from the
 * LRU keyspace, and the read path only ever RAISES ledger values to the
 * shared-store values (never adds them), so an increment can be counted
 * exactly once whether it reached the shared store or only the ledger.
 *
 * Stored shape: `{ version: 1, weeks: { <isoWeek>: { <YYYY-MM-DD>:<metric>: n } } }`.
 * Aggregate integers only — no session id, no cookie, no per-serve row. The
 * file is best-effort: a failed ledger write degrades to the shared store, it
 * never fails a serve.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

/** File name under the metrics dir (`METRICS_DIR` in production). */
export const HUMAN_PROBE_LEDGER_FILE = "human-probe-days.json";

/** week → (`<YYYY-MM-DD>:<metric>` → integer). */
export type HumanProbeLedgerMap = Record<string, Record<string, number>>;

export function humanProbeLedgerPath(dir: string): string {
  return join(dir, HUMAN_PROBE_LEDGER_FILE);
}

function clampCount(n: unknown): number {
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function sanitizeWeeks(raw: unknown): HumanProbeLedgerMap {
  if (!raw || typeof raw !== "object") return {};
  const out: HumanProbeLedgerMap = {};
  for (const [week, bucket] of Object.entries(raw as Record<string, unknown>)) {
    if (!bucket || typeof bucket !== "object") continue;
    const clean: Record<string, number> = {};
    for (const [key, value] of Object.entries(bucket as Record<string, unknown>)) {
      const n = clampCount(value);
      if (n > 0) clean[key] = n;
    }
    if (Object.keys(clean).length > 0) out[week] = clean;
  }
  return out;
}

/** Read the durable ledger. A missing/corrupt file reads as empty, never throws. */
export function readHumanProbeLedger(dir: string): HumanProbeLedgerMap {
  try {
    const parsed = JSON.parse(readFileSync(humanProbeLedgerPath(dir), "utf8")) as {
      version?: unknown;
      weeks?: unknown;
    };
    return sanitizeWeeks(parsed?.weeks);
  } catch {
    return {};
  }
}

function writeHumanProbeLedger(dir: string, weeks: HumanProbeLedgerMap): void {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `human-probe-days.${randomUUID()}.tmp`);
  writeFileSync(tmp, JSON.stringify({ version: 1, weeks }));
  renameSync(tmp, humanProbeLedgerPath(dir));
}

/**
 * Serialize every ledger read-modify-write in this process, so two concurrent
 * serves cannot lose each other's increment (the same atomic posture the
 * shared store applies per key). Cross-process writers are the blue/green
 * overlap only; the read path raises, never adds, so the worst case there is
 * one undercounted increment, never an overcount.
 */
let ledgerQueue: Promise<unknown> = Promise.resolve();

function enqueue<T>(fn: () => T): Promise<T> {
  const run = ledgerQueue.then(fn);
  ledgerQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export interface HumanProbeLedgerDelta {
  week: string;
  /** The `<YYYY-MM-DD>:<metric>` day key. */
  key: string;
  by: number;
}

/**
 * Write-ahead one serve's human-probe day/metric increments to the durable
 * ledger. MUST run before the matching shared-KV increments: the ledger then
 * always holds a value at least as high as the shared store, so the read-side
 * raise can never double count a landed increment.
 */
export function appendHumanProbeDeltas(
  dir: string,
  deltas: readonly HumanProbeLedgerDelta[],
): Promise<void> {
  const usable = deltas.filter((d) => clampCount(d.by) > 0);
  if (usable.length === 0) return Promise.resolve();
  return enqueue(() => {
    try {
      const weeks = readHumanProbeLedger(dir);
      for (const d of usable) {
        const bucket = weeks[d.week] ?? {};
        bucket[d.key] = clampCount(bucket[d.key]) + clampCount(d.by);
        weeks[d.week] = bucket;
      }
      writeHumanProbeLedger(dir, weeks);
    } catch {
      // best-effort: the shared store still carries the increment
    }
  });
}

/**
 * Merge the shared store's human-probe day map into the durable ledger by
 * RAISING the ledger to the shared value, then return the merged map. A
 * `max` (never an add) is what makes this safe across a lost keyspace: after
 * an eviction the shared counter restarts at 1, while the ledger still holds
 * the recovered high-water, and a new increment that only reached the shared
 * store is raised in without counting an already-ledgered increment twice.
 */
export function mergeHumanProbeLedger(
  dir: string,
  store: HumanProbeLedgerMap,
): Promise<HumanProbeLedgerMap> {
  return enqueue(() => {
    let weeks: HumanProbeLedgerMap;
    try {
      weeks = readHumanProbeLedger(dir);
    } catch {
      return store;
    }
    let changed = false;
    for (const [week, bucket] of Object.entries(store)) {
      const dst = weeks[week] ?? {};
      for (const [key, by] of Object.entries(bucket)) {
        const n = clampCount(by);
        if (n <= 0) continue;
        if (n > clampCount(dst[key])) {
          dst[key] = n;
          changed = true;
        }
      }
      if (Object.keys(dst).length > 0) weeks[week] = dst;
    }
    if (changed) {
      try {
        writeHumanProbeLedger(dir, weeks);
      } catch {
        // best-effort — the in-memory merged map still answers this read
      }
    }
    return weeks;
  });
}

/** Test hook: drop the serialization queue. */
export function resetHumanProbeLedgerQueue(): void {
  ledgerQueue = Promise.resolve();
}
