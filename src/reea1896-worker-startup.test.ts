import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The ingest worker must claim its first job as soon as it can. A restart used
 * to spend ~3.5 min before the first claim (the clearance solve twice, the
 * policy/price-rule backfills over 185k offers and the product-stats rebuild),
 * so a sweep longer than the gap between deploys never finished.
 */
const worker = readFileSync(join(process.cwd(), "worker/index.mjs"), "utf8");

/**
 * Where the queue starts claiming. The old main loop anchor (`let lastSchedule`)
 * is gone: scheduling and the heartbeat have their own timers now, and the
 * claims run in the pool task. This is the point the startup ordering is
 * measured against.
 */
const QUEUE_START = "const poolTask = (async () => {";

function between(start: string, end: string): string {
  const from = worker.indexOf(start);
  const to = worker.indexOf(end);
  expect(from).toBeGreaterThan(-1);
  expect(to).toBeGreaterThan(from);
  return worker.slice(from, to);
}

describe("ingest worker startup", () => {
  it("does not await the clearance solve before the queue starts", () => {
    const startup = between("let stopping = false;", QUEUE_START);
    // The pre-loop `imageCookies = await imageClearanceCookies(...)` is gone:
    // the image task fetches the cookies itself before its first drain.
    expect(startup).not.toMatch(/\n  imageCookies = await imageClearanceCookies/);
    expect(startup).toContain("imageCookies = await imageClearanceCookies(db, sources, shutdown.signal);");
  });

  it("runs the catalog backfills and the stats rebuild beside the queue, not before it", () => {
    const startup = between("let stopping = false;", QUEUE_START);
    expect(startup).toContain("const catalogTask = (async () => {");
    expect(startup).toContain("await backfillCatalog(shutdown.signal);");
    expect(startup).not.toMatch(/\n  await backfillCommercialPolicies/);
    expect(startup).not.toMatch(/\n  await backfillPriceRules/);
    expect(startup).not.toMatch(/\n  await rebuildProductStats\(db, log\);/);
  });

  it("marks the worker ready before the main loop claims a job", () => {
    const started = worker.indexOf('log("worker-started"');
    expect(started).toBeGreaterThan(-1);
    expect(started).toBeLessThan(worker.indexOf(QUEUE_START));
  });

  it("starts the matcher rebuild beside the backfills, not behind them", () => {
    // The rebuild reads only stored payloads, identities and aliases, so the
    // commercial/price backfills are not a prerequisite. Awaiting them starved
    // the pass: the backfills scan ~370k offers, and a deploy restarted the
    // worker before the rebuild reached its first chunk.
    expect(between("const rematchTask", "const fetchers")).not.toContain("await catalogTask;");
  });

  it("starts a pending rebuild before the repair lane that would replace it", () => {
    // The twin scan reads the whole catalog; running it first consumed the
    // window a deploy leaves, so the rebuild never reached a chunk.
    const task = between("const rematchTask", "const fetchers");
    expect(task.indexOf("const rebuildPending")).toBeGreaterThan(-1);
    expect(task.indexOf("const rebuildPending")).toBeLessThan(task.indexOf("const twins = await mergeTitleTwins"));
    expect(task).toMatch(/if \(!rebuildPending\) \{/);
  });

  it("keeps the one-shot modes on the old ordering", () => {
    expect(worker).toContain('if (mode !== "") await backfillCatalog();');
  });
});
