#!/usr/bin/env node
/**
 * REEA-1250 — deploy-gate / uptime assertion for the app's memory headroom.
 * REEA-1718 — rewritten around scripts/memory-gate-core.mjs after the gate
 * rolled back a QA-verified head on a probe timeout while reporting the
 * page-weight gate's byte counts.
 *
 * Security follow-up REEA-1245 measured the browser-clearance tier ratcheting
 * the app container toward its 6 GiB cgroup: a 9.6 h instance sat at
 * 5.077-5.411 GiB `docker stats` (VmRSS 4.73 GiB), and a 40-query burst on a
 * fresh instance settled ~0.88 GiB above its baseline and never returned. The
 * failure mode is an OOM kill and a container restart, i.e. a short outage for
 * every shopper.
 *
 * This script turns that measurement into a gate: it drives a bounded burst of
 * distinct `/results` queries (the fan-out path that grows the browser tier),
 * then reads the runtime memory picture from `/api/memory` — the container that
 * answers the public host, i.e. the serving slot — and asserts:
 *
 *   1. the image's explicit V8 heap cap is in force (`heapCapOk`);
 *   2. cgroup ANONYMOUS memory stays below 70% of the limit — `memory.current`
 *      is also recorded, but it carries reclaimable page cache from the
 *      durable volumes and is only a warning above 85%;
 *   3. the process did not restart during the burst (`uptimeSeconds` did not
 *      go backwards), the off-box proxy for "no OOMKilled event";
 *   4. with `--settle-ms`, the post-burst anonymous figure returns within 20%
 *      of the pre-burst level — the acceptance criterion from the ticket.
 *      Run this on an instance at least 2 h old; a fresh deploy's baseline is
 *      artificially low and the ratio is not meaningful yet.
 *
 * Exit codes (REEA-1718):
 *   0 = pass.
 *   1 = a real memory regression (the deploy workflow rolls back on it).
 *   2 = the gate could not MEASURE — every `/api/memory` attempt timed out or
 *       answered non-200. Deliberately conservative: an unmeasured build is
 *       not promoted. The result document says "unmeasured", so the run log
 *       never presents a probe timeout as a memory comparison.
 *
 * Throttle-aware: the app's per-IP page gate answers 429 + Retry-After, so the
 * burst retries through scripts/smoke-http.mjs instead of reading pacing as a
 * broken build.
 *
 * Usage:
 *   node scripts/memory-gate.mjs --base https://host [--queries 40]
 *     [--concurrency 2] [--settle-ms 300000] [--echo-attempts 2]
 * or set SMOKE_BASE_URL / MEMORY_GATE_BASE.
 *
 * Result file: `MEMORY_GATE_RESULT_FILE` (default `memory-gate-result.json` in
 * the repo root) for the nightly workflow run log.
 */

import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { fetchWithThrottleRetry } from "./smoke-http.mjs";
// REEA-1463 — the burst and /api/memory reads are probe traffic.
import { PROBE_HEADERS } from "./probe-headers.mjs";
import {
  EXIT_FAIL,
  EXIT_PASS,
  EXIT_UNMEASURED,
  buildResultDocument,
  evaluateBaseline,
  evaluatePostBurst,
  evaluateSettled,
  memoryOf,
  parseConfig,
} from "./memory-gate-core.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const RESULT_FILE =
  process.env.MEMORY_GATE_RESULT_FILE ?? path.join(REPO_ROOT, "memory-gate-result.json");

const config = parseConfig(process.argv.slice(2), process.env);

/**
 * Distinct, realistic shopper queries. Distinctness is the point: a repeat
 * query replays the shared snapshot/cache and never exercises the fan-out.
 */
const QUERIES_POOL = [
  "iPhone 17 Pro",
  "iPhone 16",
  "Samsung Galaxy S25",
  "Samsung Galaxy A56",
  "laptop",
  "gaming laptop",
  "MacBook Air M4",
  "iPad Air",
  "air fryer",
  "coffee machine",
  "Nespresso capsules",
  "baby diapers",
  "Pampers size 4",
  "olive oil",
  "basmati rice",
  "washing machine",
  "refrigerator",
  "air conditioner",
  "split AC 1.5 ton",
  "television 65 inch",
  "OLED TV",
  "PlayStation 5",
  "Nintendo Switch",
  "Xbox Series X",
  "wireless earbuds",
  "AirPods Pro",
  "smart watch",
  "Apple Watch Series 10",
  "power bank",
  "vacuum cleaner",
  "robot vacuum",
  "blender",
  "microwave oven",
  "electric kettle",
  "toaster",
  "hair dryer",
  "perfume",
  "Dior Sauvage",
  "skin care serum",
  "running shoes",
];

function queryAt(index) {
  const base = QUERIES_POOL[index % QUERIES_POOL.length];
  // Guarantee distinct URLs even past the pool length.
  return index < QUERIES_POOL.length ? base : `${base} ${index + 1}`;
}

function mb(bytes) {
  return bytes == null ? "?" : `${(Number(bytes) / (1024 * 1024)).toFixed(1)} MiB`;
}

function pct(value) {
  return value == null ? "?" : `${Number(value).toFixed(2)}%`;
}

/**
 * REEA-1718 — one `/api/memory` sample, with bounded retries. The route reads
 * the cgroup and the process only (the retired `/api/memory` paid for a retailer
 * fan-out to answer the same number), so a slow sample means the app itself is
 * busy, not that the probe is expensive. Each attempt gets its own timeout and
 * the caller decides whether "no sample" is a failure.
 */
async function sampleMemory(label) {
  let lastError = null;
  for (let attempt = 1; attempt <= config.echoAttempts; attempt += 1) {
    try {
      const res = await fetchWithThrottleRetry(
        `${config.base}/api/memory`,
        () => ({
          headers: { ...PROBE_HEADERS, accept: "application/json" },
          redirect: "follow",
          signal: AbortSignal.timeout(config.echoTimeoutMs),
        }),
        { log: console.log },
      );
      if (!res.ok) throw new Error(`${label} /api/memory returned HTTP ${res.status}`);
      const body = await res.json();
      if (!body || typeof body !== "object") {
        throw new Error(`${label} /api/memory answered no JSON object`);
      }
      if (!memoryOf(body)) throw new Error(`${label} /api/memory carried no memory object`);
      return body;
    } catch (err) {
      lastError = err;
      console.error(
        `  ${label} /api/memory attempt ${attempt}/${config.echoAttempts} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      if (attempt < config.echoAttempts) {
        await new Promise((resolve) => setTimeout(resolve, 5_000));
      }
    }
  }
  throw new Error(
    `${label} /api/memory did not answer after ${config.echoAttempts} attempt(s) of ${config.echoTimeoutMs / 1000}s: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
}

async function burst() {
  let next = 0;
  let answered = 0;
  let failed = 0;
  let skipped = 0;
  const started = Date.now();
  const deadline = started + config.burstDeadlineMs;
  async function worker() {
    while (next < config.queries) {
      // REEA-1718 — bound the burst so the gate cannot run past its step
      // timeout on a slow app. Queries never launched are counted as skipped,
      // not as failures: the memory assertion is about the process after the
      // fan-out that actually ran.
      if (Date.now() > deadline) {
        skipped += 1;
        next += 1;
        continue;
      }
      const index = next++;
      const url = `${config.base}/results?q=${encodeURIComponent(queryAt(index))}`;
      try {
        const res = await fetchWithThrottleRetry(
          url,
          () => ({
            headers: {
              ...PROBE_HEADERS,
              accept: "text/html",
              // Force the cold/staged render the gate is about; a warm serve
              // replays a snapshot and skips the fan-out.
              cookie: "rc_refresh=1",
              "cache-control": "max-age=0",
              "user-agent":
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36",
            },
            redirect: "follow",
            signal: AbortSignal.timeout(60_000),
          }),
          { log: console.log },
        );
        if (!res.ok) throw new Error(`/results?q=${queryAt(index)} returned HTTP ${res.status}`);
        // Drain the body: the staged fan-out runs behind the streamed render,
        // so cancelling early can leave the burst measuring a half-walk.
        await res.text();
        answered += 1;
      } catch (err) {
        failed += 1;
        console.error(`  burst query ${index + 1}/${config.queries} failed: ${err.message}`);
      }
    }
  }
  await Promise.all(Array.from({ length: config.concurrency }, () => worker()));
  return { answered, failed, skipped, ms: Date.now() - started };
}

function summarize(label, memory) {
  console.log(
    `${label}: anon=${mb(memory?.anonBytes)} (${pct(memory?.anonPercent)}) used=${mb(
      memory?.usedBytes,
    )} (${pct(memory?.usedPercent)}) rss=${mb(memory?.rssBytes)} heap=${mb(
      memory?.heapUsedBytes,
    )}/${mb(memory?.heapLimitBytes)} capOk=${memory?.heapCapOk} uptime=${memory?.uptimeSeconds}s`,
  );
}

function writeResult(doc) {
  try {
    writeFileSync(RESULT_FILE, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
  } catch {
    /* a result file must never turn a green gate red */
  }
}

async function main() {
  if (!config.base) {
    console.error("MEMORY GATE FAILED — no base URL (pass --base or set SMOKE_BASE_URL)");
    writeResult(
      buildResultDocument({
        config,
        status: "unmeasured",
        problems: ["no base URL (pass --base or set SMOKE_BASE_URL)"],
        error: "no base URL",
      }),
    );
    process.exit(EXIT_UNMEASURED);
  }

  console.log(
    `MEMORY GATE — ${config.base} — ${config.queries} distinct /results queries, concurrency ${config.concurrency}, burst deadline ${Math.round(config.burstDeadlineMs / 1000)}s`,
  );

  let baselineEcho;
  try {
    baselineEcho = await sampleMemory("baseline");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`MEMORY GATE UNMEASURED — ${message}`);
    writeResult(
      buildResultDocument({
        config,
        status: "unmeasured",
        problems: [message],
        error: message,
      }),
    );
    process.exit(EXIT_UNMEASURED);
  }
  const baseline = memoryOf(baselineEcho);
  summarize("baseline", baseline);
  const baselineVerdict = evaluateBaseline(baseline);
  if (baselineVerdict.problems.length > 0) {
    for (const problem of baselineVerdict.problems) console.error(`  FAIL: ${problem}`);
    console.error(`MEMORY GATE FAILED — ${config.base}`);
    writeResult(
      buildResultDocument({
        config,
        status: "fail",
        problems: baselineVerdict.problems,
        baseline,
      }),
    );
    process.exit(EXIT_FAIL);
  }

  const burstResult = await burst();
  console.log(
    `burst: ${burstResult.answered}/${config.queries} answered, ${burstResult.failed} failed, ${burstResult.skipped} skipped, ${(burstResult.ms / 1000).toFixed(1)}s`,
  );

  // Give the app one settle beat so the last navigation's recycle can run
  // before the post-burst sample; a recycle requested by the final page drains
  // as that page closes.
  await new Promise((resolve) => setTimeout(resolve, 5_000));

  let afterEcho;
  try {
    afterEcho = await sampleMemory("post-burst");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`MEMORY GATE UNMEASURED — ${message}`);
    writeResult(
      buildResultDocument({
        config,
        status: "unmeasured",
        problems: [message],
        baseline,
        burst: burstResult,
        error: message,
      }),
    );
    process.exit(EXIT_UNMEASURED);
  }
  const after = memoryOf(afterEcho);
  summarize("post-burst", after);
  const post = evaluatePostBurst({
    before: baseline,
    after,
    burst: burstResult,
    config,
  });

  let settled = null;
  if (config.settleMs > 0) {
    console.log(`settling ${(config.settleMs / 1000).toFixed(0)}s before the return-to-baseline sample…`);
    await new Promise((resolve) => setTimeout(resolve, config.settleMs));
    let settledEcho;
    try {
      settledEcho = await sampleMemory("settled");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`MEMORY GATE UNMEASURED — ${message}`);
      writeResult(
        buildResultDocument({
          config,
          status: "unmeasured",
          problems: [message],
          baseline,
          post: after,
          burst: burstResult,
          error: message,
        }),
      );
      process.exit(EXIT_UNMEASURED);
    }
    const settledMemory = memoryOf(settledEcho);
    summarize("settled", settledMemory);
    settled = evaluateSettled({ before: baseline, settled: settledMemory, config });
  }

  const problems = [...post.problems, ...(settled?.problems ?? [])];
  const warnings = [...post.warnings];
  for (const warning of warnings) console.warn(`  WARNING: ${warning}`);

  console.log(
    `MEMORY_GATE: ${JSON.stringify({
      base: config.base,
      queries: config.queries,
      concurrency: config.concurrency,
      answered: burstResult.answered,
      failed: burstResult.failed,
      skipped: burstResult.skipped,
      baselineAnonPercent: baseline?.anonPercent ?? null,
      postAnonPercent: after?.anonPercent ?? null,
      postUsedPercent: after?.usedPercent ?? null,
      measured: post.numbers?.measured ?? null,
      budget: post.numbers?.budget ?? null,
      heapCapOk: after?.heapCapOk === true,
      uptimeBefore: baseline?.uptimeSeconds ?? null,
      uptimeAfter: after?.uptimeSeconds ?? null,
      settledRatio: settled?.ratio ?? null,
      problems,
    })}`,
  );

  writeResult(
    buildResultDocument({
      config,
      status: problems.length === 0 ? "pass" : "fail",
      problems,
      warnings,
      baseline,
      post: after,
      burst: burstResult,
      settled,
    }),
  );

  if (problems.length > 0) {
    for (const problem of problems) console.error(`  FAIL: ${problem}`);
    console.error(`MEMORY GATE FAILED — ${config.base}`);
    process.exit(EXIT_FAIL);
  }
  console.log(`MEMORY GATE PASSED — ${config.base}`);
  process.exit(EXIT_PASS);
}

main().catch((err) => {
  console.error(`MEMORY GATE FAILED — ${err instanceof Error ? err.message : String(err)}`);
  process.exit(EXIT_FAIL);
});
