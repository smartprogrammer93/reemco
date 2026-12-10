import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A deploy that restarts the ingest worker used to SIGKILL it after the full
 * 300 s stop grace: several tasks slept or drained without observing the stop.
 * These pins keep every task abortable and the exit inside the 60 s grace.
 */
const worker = readFileSync(join(process.cwd(), "worker/index.mjs"), "utf8");
const store = readFileSync(join(process.cwd(), "src/lib/images/store.ts"), "utf8");
const compose = readFileSync(join(process.cwd(), "infra/compose.prod.yml"), "utf8");
const deploy = readFileSync(join(process.cwd(), "infra/scripts/deploy.sh"), "utf8");

describe("ingest worker shutdown", () => {
  it("waits with an abortable timer instead of a plain setTimeout", () => {
    expect(worker).toContain('import { setTimeout as delay } from "node:timers/promises";');
    expect(worker).toContain("async function idle(ms, signal)");
    expect(worker).toContain("await delay(ms, undefined, { signal });");
    // No task may sleep through a restart on a bare timer.
    expect(worker).not.toMatch(/new Promise\(\(resolve\) => setTimeout\(resolve, IDLE_POLL_MS\)\)/);
    expect(worker).not.toMatch(/new Promise\(\(resolve\) => setTimeout\(resolve, 60 \* 1000\)\)/);
    expect(worker).not.toMatch(/for \(let waited = 0; waited </);
  });

  it("passes the shutdown signal into the backfills, the image drain and enrichment", () => {
    expect(worker).toContain("await backfillCatalog(shutdown.signal);");
    expect(worker).toContain("backfillCommercialPolicies(db, sources, { signal })");
    expect(worker).toContain("backfillPriceRules(db, sources, { signal })");
    expect(worker).toContain("await drainImages(db, 1, imageAliases, imageRewrites, imageRefererMap, imageCookies, imageEgressMap, imageConcurrencyMap, imageFetchMap, shutdown.signal);");
    expect(worker).toContain("imageClearanceCookies(db, sources, shutdown.signal)");
    expect(worker).toContain("signal: shutdown.signal,");
    // An in-flight image row (its fetch budget is 90 s) races the abort, hands
    // the row back and frees the slot instead of holding the container open.
    expect(store).toContain('new Promise<"abort">((resolve) => {');
    expect(store).toContain("aborted,");
    expect(store).toContain("last_error = 'stopped'");
    expect(store).toContain('options.log?.("image-row-aborted"');
  });

  it("logs each task's stop and exits past a 45 s deadline", () => {
    expect(worker).toContain('log("worker-task-stopped", { task, ms: Date.now() - shutdownClock.at })');
    expect(worker).toContain('log("worker-shutdown-deadline", { ms: deadlineMs, pending: [...pending] })');
    expect(worker).toContain("const SHUTDOWN_DEADLINE_MS = 45_000;");
    expect(worker).toContain("process.exit(0);");
    // The deadline only arms on the stop, not at process start.
    expect(worker).toContain('signal.addEventListener("abort", armDeadline, { once: true });');
    // A pool whose end() waits on a checked-out connection must not hold the
    // container open past the grace: the exit is bounded and explicit.
    expect(worker).toContain("await Promise.race([db.close(), delay(5_000)]);");
    expect(worker).toContain('log("worker-stopped", { ms: shutdownClock.at ? Date.now() - shutdownClock.at : 0 });');
  });

  it("keeps the container grace at 60 s so the deploy worker phase stays short", () => {
    expect(compose).toMatch(/stop_grace_period: 60s/);
    expect(compose).not.toMatch(/stop_grace_period: 300s/);
    expect(deploy).toContain("up to stop_grace_period (60 s)");
  });
});
