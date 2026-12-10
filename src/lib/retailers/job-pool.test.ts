import { describe, expect, it } from "vitest";
import { runJobPool } from "@/lib/retailers/job-pool";

interface FakeJob {
  id: string;
  retailer: string;
  minutes: number;
}

/**
 * A simulated clock: `sleep` registers a wake-up instead of waiting, and the
 * pump moves virtual time to the earliest wake-up. An hour of queue time runs
 * in milliseconds, and the order of events is the one a real clock would give.
 */
function simulatedClock() {
  let now = 0;
  const timers: { at: number; resolve: () => void }[] = [];
  let scheduled = false;

  const schedulePump = () => {
    if (scheduled || timers.length === 0) return;
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      if (timers.length === 0) return;
      timers.sort((a, b) => a.at - b.at);
      now = Math.max(now, timers[0]!.at);
      const due = timers.filter((timer) => timer.at <= now);
      for (const timer of due) timers.splice(timers.indexOf(timer), 1);
      for (const timer of due) timer.resolve();
      schedulePump();
    }, 0);
  };

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      timers.push({ at: now + ms, resolve });
      schedulePump();
    });

  return { sleep, now: () => now };
}

function fakeQueue(jobs: FakeJob[]) {
  const queued = [...jobs];
  const claim = async (excludeRetailers: string[]): Promise<FakeJob | null> => {
    const index = queued.findIndex((job) => !excludeRetailers.includes(job.retailer));
    if (index === -1) return null;
    return queued.splice(index, 1)[0] ?? null;
  };
  return { claim, remaining: () => queued.length };
}

describe("ingest job pool", () => {
  it("finishes ten one-minute jobs while a sixty-minute sweep runs", async () => {
    const clock = simulatedClock();
    const long: FakeJob = { id: "long", retailer: "ace-hardware", minutes: 60 };
    const short: FakeJob[] = Array.from({ length: 10 }, (_, index) => ({
      id: `short-${index}`,
      retailer: `store-${index}`,
      minutes: 1,
    }));
    const { claim } = fakeQueue([long, ...short]);

    const started: { id: string; at: number }[] = [];
    const finished: { id: string; at: number }[] = [];
    let active = 0;
    let peak = 0;

    await runJobPool<FakeJob>({
      slots: 4,
      claim,
      sleep: clock.sleep,
      drainWhenIdle: true,
      idlePollMs: 60_000,
      run: async (job) => {
        active += 1;
        peak = Math.max(peak, active);
        started.push({ id: job.id, at: clock.now() });
        await clock.sleep(job.minutes * 60_000);
        finished.push({ id: job.id, at: clock.now() });
        active -= 1;
      },
    });

    // The whole queue drained, and the long sweep was last: every short job
    // found a slot while it was still running instead of waiting it out.
    expect(finished).toHaveLength(11);
    expect(finished[finished.length - 1]?.id).toBe("long");
    expect(finished.find((job) => job.id === "long")?.at).toBe(60 * 60_000);

    const shortDone = finished.filter((job) => job.id.startsWith("short-"));
    expect(shortDone).toHaveLength(10);
    // Three short jobs per slot round: ten jobs finish by simulated minute 4,
    // long before the sixty-minute sweep ends.
    expect(Math.max(...shortDone.map((job) => job.at))).toBeLessThanOrEqual(4 * 60_000);

    // Four slots ran together, never more.
    expect(peak).toBe(4);
    // The long sweep started first and was still running when every short job
    // had finished.
    expect(started[0]?.id).toBe("long");
    expect(finished.every((job) => job.id === "long" || job.at < 60 * 60_000)).toBe(true);
  });

  it("never runs two jobs for the same retailer at once", async () => {
    const clock = simulatedClock();
    const jobs: FakeJob[] = [
      { id: "dup-1", retailer: "boutiqaat", minutes: 2 },
      { id: "dup-2", retailer: "boutiqaat", minutes: 2 },
      { id: "other", retailer: "home-centre", minutes: 1 },
    ];
    const { claim } = fakeQueue(jobs);

    const exclusions: string[][] = [];
    const spans: { id: string; start: number; end: number }[] = [];

    await runJobPool<FakeJob>({
      slots: 2,
      claim: async (excludeRetailers) => {
        exclusions.push([...excludeRetailers]);
        return claim(excludeRetailers);
      },
      sleep: clock.sleep,
      drainWhenIdle: true,
      idlePollMs: 60_000,
      run: async (job) => {
        const start = clock.now();
        await clock.sleep(job.minutes * 60_000);
        spans.push({ id: job.id, start, end: clock.now() });
      },
    });

    // A claim made while Boutiqaat had a job in flight was told to skip it.
    expect(exclusions.some((exclude) => exclude.includes("boutiqaat"))).toBe(true);

    // The second Boutiqaat job started only after the first had finished.
    const first = spans.find((span) => span.id === "dup-1");
    const second = spans.find((span) => span.id === "dup-2");
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(second!.start).toBeGreaterThanOrEqual(first!.end);
  });

  it("keeps the pool alive when a claim fails", async () => {
    const clock = simulatedClock();
    const { claim, remaining } = fakeQueue([
      { id: "one", retailer: "store-one", minutes: 1 },
      { id: "two", retailer: "store-two", minutes: 1 },
    ]);
    let claims = 0;
    const done: string[] = [];

    await runJobPool<FakeJob>({
      slots: 2,
      claim: async (excludeRetailers) => {
        claims += 1;
        if (claims === 1) throw new Error("database unavailable");
        return claim(excludeRetailers);
      },
      sleep: clock.sleep,
      drainWhenIdle: true,
      idlePollMs: 60_000,
      run: async (job) => {
        done.push(job.id);
        await clock.sleep(job.minutes * 60_000);
      },
    });

    expect(remaining()).toBe(0);
    expect(done.sort()).toEqual(["one", "two"]);
  });

  it("frees a slot when a job throws instead of stopping the pool", async () => {
    const clock = simulatedClock();
    const { claim, remaining } = fakeQueue([
      { id: "boom", retailer: "store-boom", minutes: 1 },
      { id: "ok", retailer: "store-ok", minutes: 1 },
    ]);
    const done: string[] = [];

    await runJobPool<FakeJob>({
      slots: 1,
      claim,
      sleep: clock.sleep,
      drainWhenIdle: true,
      idlePollMs: 60_000,
      run: async (job) => {
        await clock.sleep(job.minutes * 60_000);
        if (job.id === "boom") throw new Error("source failed");
        done.push(job.id);
      },
    });

    expect(remaining()).toBe(0);
    expect(done).toEqual(["ok"]);
  });

  it("tells each slot its index so one slot can be reserved", async () => {
    const clock = simulatedClock();
    const { claim } = fakeQueue([
      { id: "one", retailer: "store-one", minutes: 1 },
      { id: "two", retailer: "store-two", minutes: 1 },
      { id: "three", retailer: "store-three", minutes: 1 },
    ]);
    const slotsSeen: number[] = [];

    await runJobPool<FakeJob>({
      slots: 3,
      claim: async (excludeRetailers, slotIndex) => {
        slotsSeen.push(slotIndex);
        return claim(excludeRetailers);
      },
      sleep: clock.sleep,
      drainWhenIdle: true,
      idlePollMs: 60_000,
      run: async (job) => {
        await clock.sleep(job.minutes * 60_000);
      },
    });

    expect(new Set(slotsSeen)).toEqual(new Set([0, 1, 2]));
  });
});
