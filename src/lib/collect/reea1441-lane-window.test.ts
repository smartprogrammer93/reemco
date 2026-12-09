/**
 * REEA-1441 — the lane-health seven-day window and the weekly store must
 * survive an eviction/deploy, and an empty window must fail loudly.
 *
 * The measured defect: the shared Valkey is a 384 MB `allkeys-lru` keyspace
 * shared with the 1 MiB page-body cache. W49 survived while W48 did not, and
 * `lane_health:v1` (one blob) was recreated with only the current day. The
 * reader was not filtering — the keys were gone. These pins cover the fix:
 * the durable mirror, the same-basis day reconstruction, the scaled day guard
 * and the coverage/empty-reason contract.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SharedKv } from "@/lib/collect/kv";
import {
  LANE_HEALTH_KEY,
  emptyLaneHealthState,
  mergeLaneHealthStates,
  readLaneHealth,
  readLaneHealthMirror,
  resetLaneHealthMirrorState,
  utcDayOf,
  writeLaneHealthMirror,
  type LaneHealthState,
} from "@/lib/collect/lane-health";
import {
  laneQuarantineWindow,
  laneWindowCoverage,
  laneHealthTable,
} from "@/lib/collect/lane-quarantine";
import { backfillLaneWindow } from "@/lib/collect/lane-window-backfill";
import {
  readWeeklyCountersDetailed,
  resetWeeklyMirrorState,
  type WeekCountersMap,
} from "@/lib/metrics";

const NOW = Date.parse("2026-12-01T12:00:00.000Z");

function lane(days: Array<[string, number, number]>) {
  return {
    days: days.map(([day, attempts, failures]) => ({ day, attempts, failures })),
    canaryStreak: 0,
  };
}

function state(lanes: Record<string, ReturnType<typeof lane>>): LaneHealthState {
  return { version: 1, lanes };
}

/** Minimal in-memory KV with the enumeration ops the weekly reader uses. */
function fakeKv(seed: Record<string, string> = {}): SharedKv {
  const map = new Map(Object.entries(seed));
  return {
    async get(key) {
      return map.get(key) ?? null;
    },
    async set(key, value) {
      map.set(key, value);
      return true;
    },
    async keys(pattern) {
      const prefix = pattern.replace(/\*$/, "");
      return [...map.keys()].filter((k) => k.startsWith(prefix)).sort();
    },
    async mget(keys) {
      return keys.map((k) => map.get(k) ?? null);
    },
  };
}

describe("REEA-1441 — lane-health durable mirror", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "reea1441-lh-"));
    process.env.LANE_HEALTH_MIRROR_FILE = join(dir, "lane-health.json");
    resetLaneHealthMirrorState();
    // REEA-1585 — the mirror write/read prune against the real clock, so the
    // fixture's 2026-11-24 day silently fell out of the 8-day retention at the
    // next UTC midnight. Pin the clock to the fixture's NOW.
    vi.spyOn(Date, "now").mockReturnValue(NOW);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.LANE_HEALTH_MIRROR_FILE;
    resetLaneHealthMirrorState();
    rmSync(dir, { recursive: true, force: true });
  });

  it("recovers a window the shared blob lost from the durable mirror", async () => {
    const mirrorState = state({
      Xcite: lane([
        ["2026-11-24", 120, 40],
        ["2026-11-25", 130, 50],
        ["2026-11-30", 140, 60],
      ]),
    });
    expect(writeLaneHealthMirror(mirrorState)).toBe(true);
    expect(readLaneHealthMirror()).toMatchObject(mirrorState);

    // The KV blob is the recreated one: only today.
    const kv = fakeKv({
      [LANE_HEALTH_KEY]: JSON.stringify(state({ Xcite: lane([["2026-12-01", 90, 30]]) })),
    });
    const read = await readLaneHealth({ kv });
    expect(read.source).toBe("kv+mirror");
    expect(read.reachable).toBe(true);
    expect(read.mirrorDays).toBeGreaterThan(0);
    const days = read.state.lanes.Xcite.days.map((d) => d.day).sort();
    expect(days).toEqual(["2026-11-24", "2026-11-25", "2026-11-30", "2026-12-01"]);
  });

  it("uses the mirror when the KV read is empty, and merges the earliest bucket start", async () => {
    writeLaneHealthMirror(
      state({ Xcite: lane([["2026-11-30", 140, 60]]) }),
    );
    const read = await readLaneHealth({ kv: fakeKv() });
    expect(read.source).toBe("mirror");
    expect(read.state.lanes.Xcite.days).toHaveLength(1);

    const merged = mergeLaneHealthStates(
      state({ Xcite: lane([["2026-11-30", 140, 60]]) }),
      state({ Xcite: lane([["2026-11-30", 200, 100]]) }),
    );
    expect(merged.lanes.Xcite.days[0]?.attempts).toBe(200);
  });

  it("does not write a mirror when the store has no METRICS_DIR/mirror path", () => {
    delete process.env.LANE_HEALTH_MIRROR_FILE;
    resetLaneHealthMirrorState();
    expect(writeLaneHealthMirror(state({ Xcite: lane([["2026-11-30", 1, 0]]) }))).toBe(false);
  });
});

describe("REEA-1441 — same-basis day reconstruction", () => {
  it("reconstructs the one missing window day from the weekly residual", () => {
    const fixture = state({
      Xcite: lane([["2026-12-01", 100, 50]]),
      "Lulu Hypermarket": lane([["2026-12-01", 100, 5]]),
    });
    const weeks: WeekCountersMap = {
      "2026-W49": {
        searches: 300,
        retailer_adapter_attempts: { Xcite: 300, "Lulu Hypermarket": 300 },
        retailer_adapter_failures: { Xcite: 150, "Lulu Hypermarket": 15 },
      } as unknown as WeekCountersMap["2026-W49"],
    };
    const out = backfillLaneWindow(fixture, NOW, weeks);
    expect(out.backfilledDays).toEqual([
      { day: "2026-11-30", week: "2026-W49", source: "weekly_residual", lanes: 2, attempts: 400 },
    ]);
    expect(out.state.lanes.Xcite.days.find((d) => d.day === "2026-11-30")).toMatchObject({
      attempts: 200,
      failures: 100,
      derived: "weekly_residual",
    });
  });

  it("does not fabricate a day when a week has more than one missing window day", () => {
    const fixture = state({ Xcite: lane([["2026-12-01", 100, 50]]) });
    const weeks: WeekCountersMap = {
      "2026-W48": {
        searches: 600,
        retailer_adapter_attempts: { Xcite: 600 },
        retailer_adapter_failures: { Xcite: 300 },
      } as unknown as WeekCountersMap["2026-W48"],
    };
    const out = backfillLaneWindow(fixture, NOW, weeks);
    expect(out.backfilledDays).toEqual([]);
    expect(out.state.lanes.Xcite.days.map((d) => d.day)).toEqual(["2026-12-01"]);
  });
});

describe("REEA-1441 — window coverage is loud, not healthy", () => {
  it("reports the seven missing complete days and no reset marker on an empty state", () => {
    const coverage = laneWindowCoverage(emptyLaneHealthState(), NOW);
    expect(coverage.coveredDays).toEqual([]);
    expect(coverage.missingDays).toEqual(laneQuarantineWindow(NOW).days);
    expect(coverage.resetAt).toBeNull();
    expect(laneHealthTable(emptyLaneHealthState(), NOW)).toEqual([]);
  });

  it("reports the covered day once the reconstructed record is present", () => {
    const fixture = state({ Xcite: lane([["2026-11-30", 200, 100]]) });
    const coverage = laneWindowCoverage(fixture, NOW);
    expect(coverage.coveredDays).toEqual(["2026-11-30"]);
    expect(coverage.missingDays).toHaveLength(6);
    expect(coverage.resetAt).toBe("2026-11-30");
    expect(coverage.totalAttempts).toBe(200);
    expect(laneHealthTable(fixture, NOW).map((r) => r.merchant)).toEqual(["Xcite"]);
  });
});

describe("REEA-1441 — weekly durable mirror", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "reea1441-wk-"));
    resetWeeklyMirrorState();
  });

  afterEach(() => {
    resetWeeklyMirrorState();
    rmSync(dir, { recursive: true, force: true });
  });

  it("recovers an evicted week from the durable mirror", async () => {
    const full = fakeKv({
      "metrics:weekly:v2:2026-W48:searches": "100",
      "metrics:weekly:v2:2026-W48:att:Xcite": "50",
      "metrics:weekly:v2:2026-W49:searches": "200",
      "metrics:weekly:v2:2026-W49:att:Xcite": "60",
    });
    const first = await readWeeklyCountersDetailed({ kv: full, dir });
    expect(Object.keys(first.weeks).sort()).toEqual(["2026-W48", "2026-W49"]);

    // Evict W48: only W49 remains. The mirror written by the first read must
    // restore W48, and the payload must say so.
    const evicted = fakeKv({
      "metrics:weekly:v2:2026-W49:searches": "200",
      "metrics:weekly:v2:2026-W49:att:Xcite": "60",
    });
    const second = await readWeeklyCountersDetailed({ kv: evicted, dir });
    expect(second.source).toBe("kv+mirror");
    expect(second.mirrorWeeks).toBe(1);
    expect(Object.keys(second.weeks).sort()).toEqual(["2026-W48", "2026-W49"]);
    expect(second.weeks["2026-W48"]?.retailer_adapter_attempts.Xcite).toBe(50);
  });

  it("returns four weeks when the store and mirror hold four", async () => {
    const seed: Record<string, string> = {};
    for (const week of ["2026-W46", "2026-W47", "2026-W48", "2026-W49"]) {
      seed[`metrics:weekly:v2:${week}:searches`] = "10";
    }
    const read = await readWeeklyCountersDetailed({ kv: fakeKv(seed), dir });
    expect(Object.keys(read.weeks).sort()).toEqual([
      "2026-W46",
      "2026-W47",
      "2026-W48",
      "2026-W49",
    ]);
  });
});

describe("REEA-1441 — bucket start marker", () => {
  // mergeLaneHealthStates prunes against the real clock (pruneLaneDays), so the
  // fixture day fell out of the 8-day retention on 2026-12-09. Pin the clock to
  // the fixture's NOW, as the mirror suite above does (REEA-1585).
  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps the earliest startedAt across a mirror merge", () => {
    const early: LaneHealthState = {
      version: 1,
      lanes: {
        Xcite: {
          days: [
            {
              day: utcDayOf(NOW),
              attempts: 10,
              failures: 1,
              startedAt: "2026-12-01T00:00:00.000Z",
            },
          ],
          canaryStreak: 0,
        },
      },
    };
    const later: LaneHealthState = {
      version: 1,
      lanes: {
        Xcite: {
          days: [
            {
              day: utcDayOf(NOW),
              attempts: 20,
              failures: 2,
              startedAt: "2026-12-01T06:00:00.000Z",
            },
          ],
          canaryStreak: 0,
        },
      },
    };
    const merged = mergeLaneHealthStates(early, later);
    expect(merged.lanes.Xcite.days[0]?.startedAt).toBe("2026-12-01T00:00:00.000Z");
    expect(merged.lanes.Xcite.days[0]?.attempts).toBe(20);
  });
});
