/**
 * REEA-1725 — the human-probe serve-level counters must survive an
 * allkeys-lru eviction and a container swap, and a genuine loss must be named
 * in the payload instead of reading as a silent 0.
 *
 * The measured defect (2026-12-05): sessions kept accumulating from the
 * beacon store while every serve-level table read zero, and a cold labelled
 * serve moved nothing on the old head. The shared Valkey is a 384 MB
 * `allkeys-lru` keyspace shared with the 1 MiB page-body cache; the rare
 * `metrics:weekly:v2:<week>:hpd:<day>:<metric>` keys were evicted, and the
 * week-granular weekly mirror treated the week as complete because
 * `searches` survived, so the evicted serve counters were never restored.
 *
 * These pins cover the fix: a durable write-ahead ledger on the persistent
 * `/data` volume, written before the shared increment; a read path that only
 * RAISES the ledger to the shared value (never adds), so a landed increment
 * is counted once and an evicted one is restored; and a `basis.reset_at` that
 * names a completed day whose page-view sessions exceed its recorded serves.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SharedKv } from "@/lib/collect/kv";
import {
  emptyWeek,
  isoWeekKey,
  readWeeklyCountersDetailed,
  recordHumanProbe5xx,
  recordHumanProbePdpSample,
  recordSearchOutcome,
  resetWeeklyMirrorState,
  weeklyMirrorPath,
  type SearchOutcome,
  type WeekCountersMap,
} from "@/lib/metrics";
import { resetHumanProbeLedgerQueue } from "@/lib/human-probe-ledger";
import { buildHumanProbeWindow } from "@/lib/human-probe";

const NOW = Date.UTC(2026, 11, 4, 12); // Friday 2026-12-04T12:00Z
const WEEK = isoWeekKey(NOW);
const DAY = "2026-12-04";

function humanOutcome(over: Partial<SearchOutcome> = {}): SearchOutcome {
  return {
    zeroOffers: false,
    offersByRetailer: { Xcite: 1 },
    serveOutcome: "full",
    serveLatencyMs: 900,
    firstCardFlushMs: 800,
    humanProbe: true,
    locale: "en",
    ...over,
  };
}

/** An atomic-counter fake with the enumeration ops the weekly reader uses. */
function incrKv(opts: { failIncr?: boolean } = {}): SharedKv & {
  store: Map<string, number>;
} {
  const store = new Map<string, number>();
  return {
    store,
    async get(key) {
      const v = store.get(key);
      return v === undefined ? null : String(v);
    },
    async set(key, value) {
      store.set(key, Number.parseInt(value, 10));
      return true;
    },
    async incr(key) {
      if (opts.failIncr) return null;
      const next = (store.get(key) ?? 0) + 1;
      store.set(key, next);
      return next;
    },
    async incrBy(key, by) {
      if (opts.failIncr) return null;
      const next = (store.get(key) ?? 0) + by;
      store.set(key, next);
      return next;
    },
    async keys(pattern) {
      const prefix = pattern.endsWith("*") ? pattern.slice(0, -1) : pattern;
      return [...store.keys()].filter((k) => k.startsWith(prefix));
    },
    async mget(keys) {
      return keys.map((k) => {
        const v = store.get(k);
        return v === undefined ? null : String(v);
      });
    },
  };
}

describe("REEA-1725 — durable human-probe serve counters", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "reea1725-hpd-"));
    resetHumanProbeLedgerQueue();
    resetWeeklyMirrorState();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    resetWeeklyMirrorState();
    resetHumanProbeLedgerQueue();
  });

  it("restores a metric the keyspace evicted from a week that otherwise survived", async () => {
    // The measured shape: W49 still holds `searches`, but every `hpd:*` key
    // is gone. The old week-granular mirror treated W49 as complete and
    // never filled the missing day counters. Seed that mirror snapshot, then
    // read a store that has the week but not the serve counters.
    const mirrorWeeks: WeekCountersMap = {
      [WEEK]: {
        ...emptyWeek(),
        searches: 100,
        human_probe_days: { [`${DAY}:serve`]: 3, [`${DAY}:loc_en`]: 3 },
      },
    };
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      weeklyMirrorPath(dir),
      JSON.stringify({ version: 1, weeks: mirrorWeeks }),
    );
    const evicted = incrKv();
    evicted.store.set(`metrics:weekly:v2:${WEEK}:searches`, 100);

    const read = await readWeeklyCountersDetailed({ kv: evicted, dir });
    expect(read.weeks[WEEK]?.searches).toBe(100);
    expect(read.weeks[WEEK]?.human_probe_days[`${DAY}:serve`]).toBe(3);
    expect(read.weeks[WEEK]?.human_probe_days[`${DAY}:loc_en`]).toBe(3);

    // The mirror refresh must write the merged (never-lower) map, so a
    // partial store read cannot erase the recorded value again.
    const refreshed = JSON.parse(readFileSync(weeklyMirrorPath(dir), "utf8")) as {
      weeks: WeekCountersMap;
    };
    expect(refreshed.weeks[WEEK]?.human_probe_days[`${DAY}:serve`]).toBe(3);
  });

  it("restores a recorded serve after the shared keyspace loses the day keys, and new serves keep counting", async () => {
    const kv = incrKv();
    for (let i = 0; i < 3; i++) {
      await recordSearchOutcome(humanOutcome(), { kv, dir, now: NOW });
    }
    const first = await readWeeklyCountersDetailed({ kv, dir });
    expect(first.weeks[WEEK]?.human_probe_days[`${DAY}:serve`]).toBe(3);
    expect(first.weeks[WEEK]?.human_probe_days[`${DAY}:loc_en`]).toBe(3);

    // Simulate the allkeys-lru eviction: a fresh, empty keyspace while the
    // durable ledger on /data survives.
    const evicted = incrKv();
    const second = await readWeeklyCountersDetailed({ kv: evicted, dir });
    expect(second.weeks[WEEK]?.human_probe_days[`${DAY}:serve`]).toBe(3);
    expect(second.weeks[WEEK]?.human_probe_days[`${DAY}:loc_en`]).toBe(3);

    // A new serve on the restarted keyspace must add to the recovered
    // high-water, not be masked by a bare max against the restarted counter.
    await recordSearchOutcome(humanOutcome(), { kv: evicted, dir, now: NOW });
    const third = await readWeeklyCountersDetailed({ kv: evicted, dir });
    expect(third.weeks[WEEK]?.human_probe_days[`${DAY}:serve`]).toBe(4);
    expect(third.weeks[WEEK]?.human_probe_days[`${DAY}:loc_en`]).toBe(4);

    const block = buildHumanProbeWindow({
      weeks: third.weeks,
      nowMs: NOW,
      servedStamp: "test",
      pageViewsByDay: { [DAY]: 4 },
    });
    expect(block.zero_offer_rate.denominator).toBe(4);
    expect(block.http_5xx.serves_total).toBe(4);
    expect(block.locale_split).toEqual({ en: 4, ar: 0 });
    expect(block.by_surface.results.samples).toBe(4);
    // A fully recovered day is not a loss.
    expect(block.basis.reset_at).toBe(null);
  });

  it("counts an increment the shared store rejected (the ledger is written first)", async () => {
    const kv = incrKv({ failIncr: true });
    await recordSearchOutcome(humanOutcome({ locale: "ar" }), { kv, dir, now: NOW });
    const read = await readWeeklyCountersDetailed({ kv: incrKv(), dir });
    expect(read.weeks[WEEK]?.human_probe_days[`${DAY}:serve`]).toBe(1);
    expect(read.weeks[WEEK]?.human_probe_days[`${DAY}:loc_ar`]).toBe(1);
  });

  it("never double counts a value that landed in both the ledger and the shared store", async () => {
    const kv = incrKv();
    await recordSearchOutcome(humanOutcome(), { kv, dir, now: NOW });
    const first = await readWeeklyCountersDetailed({ kv, dir });
    const second = await readWeeklyCountersDetailed({ kv, dir });
    expect(first.weeks[WEEK]?.human_probe_days[`${DAY}:serve`]).toBe(1);
    expect(second.weeks[WEEK]?.human_probe_days[`${DAY}:serve`]).toBe(1);
  });

  it("keeps the 5xx and product-surface day counters durable too", async () => {
    const kv = incrKv();
    await recordHumanProbe5xx({ kv, dir, now: NOW });
    await recordHumanProbePdpSample(1_500, { kv, dir, now: NOW });
    const read = await readWeeklyCountersDetailed({ kv: incrKv(), dir });
    expect(read.weeks[WEEK]?.human_probe_days[`${DAY}:5xx`]).toBe(1);
    expect(
      read.weeks[WEEK]?.human_probe_days[`${DAY}:ttv:product:ttv_band_1500_1750`],
    ).toBe(1);
  });
});

describe("REEA-1725 — a genuine serve-level loss is named, never a silent 0", () => {
  const NOW_NEXT_DAY = Date.UTC(2026, 11, 5, 12); // 2026-12-04 is complete

  it("publishes reset_at and a partial_reason when sessions exceed recorded serves", () => {
    const block = buildHumanProbeWindow({
      weeks: {},
      nowMs: NOW_NEXT_DAY,
      servedStamp: "test",
      pageViewsByDay: { [DAY]: 27 },
    });
    expect(block.n).toBe(27);
    expect(block.zero_offer_rate.denominator).toBe(0);
    expect(block.basis.reset_at).toBe(`${DAY}T00:00:00.000Z`);
    expect(block.basis.partial).toBe(true);
    expect(block.basis.partial_reason).toContain("SERVE-LEVEL DATA LOST");
    expect(block.basis.partial_reason).toContain(DAY);
  });

  it("keeps reset_at null when the serve tables agree with the session count", () => {
    const weeks: WeekCountersMap = {
      [WEEK]: {
        ...emptyWeek(),
        human_probe_days: {
          [`${DAY}:serve`]: 5,
          [`${DAY}:loc_en`]: 5,
        },
      },
    };
    const block = buildHumanProbeWindow({
      weeks,
      nowMs: NOW_NEXT_DAY,
      servedStamp: "test",
      pageViewsByDay: { [DAY]: 5 },
    });
    expect(block.basis.reset_at).toBe(null);
    expect(block.basis.partial_reason).not.toContain("SERVE-LEVEL DATA LOST");
  });

  it("does not flag the current, still-filling UTC day", () => {
    const block = buildHumanProbeWindow({
      weeks: {},
      nowMs: NOW,
      servedStamp: "test",
      pageViewsByDay: { [DAY]: 27 },
    });
    expect(block.basis.reset_at).toBe(null);
  });
});
