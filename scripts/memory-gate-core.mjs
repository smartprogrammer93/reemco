#!/usr/bin/env node
/**
 * REEA-1718 — pure core of the REEA-1250 memory headroom deploy gate.
 *
 * WHY THIS FILE EXISTS: the gate shipped in REEA-1250 with an argument parser
 * that could not tell "flag absent" from "flag set to 0". `argNumber` ran
 * `Number("")`, which is 0, so `--queries` and `--concurrency` always resolved
 * to 0 and the clamps in the caller turned that into 1 and 1. Every CI run of
 * the gate therefore drove ONE /results query, not the documented forty, and
 * the only thing it really measured was whether a single `/api/echo` read
 * answered within 60 s. On run 47398621381 that read timed out, the deploy
 * rolled back a head QA had already verified, and the ledger row that
 * explained it carried the PAGE-WEIGHT numbers (263910 B vs 640000 B) because
 * the attempt mapper copies them beside any failure. 263910 < 640000 is the
 * page-weight gate PASSING; it was never a memory comparison.
 *
 * This module holds every decision the gate makes as pure functions so both
 * directions can be pinned by a test: an under-budget sample PASSES and a
 * genuinely over-budget sample FAILS. scripts/memory-gate.mjs owns the I/O.
 *
 * What is measured: the memory picture `/api/echo` reports from INSIDE the app
 * container that answers the public host — i.e. the serving slot. The numbers
 * are the cgroup of that container: `limitBytes` is the 6 GiB app cgroup,
 * `anonBytes` is anonymous (non-reclaimable) memory, `anonPercent` is
 * anonBytes/limitBytes, `usedPercent` includes reclaimable page cache.
 */

/** The deploy workflow's step label and the ledger gate label. */
export const GATE_LABEL = "Memory headroom gate (REEA-1250)";

/** Documented burst: distinct /results queries that exercise the fan-out. */
export const DEFAULT_QUERIES = 40;
export const DEFAULT_CONCURRENCY = 2;
export const MAX_QUERIES = 200;
export const MAX_CONCURRENCY = 8;

/** The ticket's ceiling: 70% of the 6 GiB cgroup, anonymous memory only. */
export const MAX_ANON_PERCENT = 70;
/** memory.current warning line; page cache is reclaimable, so not fatal. */
export const WARN_USED_PERCENT = 85;
/** Post-burst return-to-baseline tolerance from the acceptance criteria. */
export const RETURN_TOLERANCE = 0.2;
/**
 * A transient query miss is not a memory regression: allow up to 10% of the
 * burst (at least one) to time out or answer non-200 so a busy retailer hop
 * cannot roll back a healthy build, while a wholly dead app still fails.
 */
export const BURST_FAILURE_TOLERANCE = 0.1;
/** Bound on the whole burst so the gate cannot run past the step timeout. */
export const DEFAULT_BURST_DEADLINE_MS = 8 * 60_000;
/** Per-sample `/api/echo` budget. The route does a full collection walk. */
export const DEFAULT_ECHO_TIMEOUT_MS = 120_000;
export const DEFAULT_ECHO_ATTEMPTS = 2;

export const EXIT_PASS = 0;
export const EXIT_FAIL = 1;
/** REEA-1718 — the gate could not MEASURE (probe unavailable). Treated as red. */
export const EXIT_UNMEASURED = 2;

function argValue(args, name) {
  const at = args.indexOf(name);
  if (at < 0 || at + 1 >= args.length) return null;
  return args[at + 1];
}

/**
 * REEA-1718 — a missing or malformed flag must fall back to its default. The
 * old `Number("")` path silently produced 0 and every default was dead code.
 */
export function argNumber(args, name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = argValue(args, name);
  if (raw == null || String(raw).trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function argString(args, name) {
  const raw = argValue(args, name);
  return raw == null ? "" : String(raw);
}

/**
 * Resolve the gate configuration. `env` is injectable so a test can pin the
 * defaults without touching the real process environment.
 */
export function parseConfig(args = [], env = {}) {
  const base = (
    argString(args, "--base") ||
    env.MEMORY_GATE_BASE ||
    env.SMOKE_BASE_URL ||
    env.BASE_URL ||
    ""
  )
    .trim()
    .replace(/\/+$/, "");
  const queries = argNumber(args, "--queries", DEFAULT_QUERIES, {
    min: 1,
    max: MAX_QUERIES,
  });
  const concurrency = argNumber(args, "--concurrency", DEFAULT_CONCURRENCY, {
    min: 1,
    max: MAX_CONCURRENCY,
  });
  const settleMs = argNumber(args, "--settle-ms", 0);
  const burstDeadlineMs = argNumber(args, "--burst-deadline-ms", DEFAULT_BURST_DEADLINE_MS);
  const echoTimeoutMs = argNumber(args, "--echo-timeout-ms", DEFAULT_ECHO_TIMEOUT_MS);
  const echoAttempts = argNumber(args, "--echo-attempts", DEFAULT_ECHO_ATTEMPTS, { min: 1 });
  return {
    base,
    queries,
    concurrency,
    settleMs,
    burstDeadlineMs,
    echoTimeoutMs,
    echoAttempts,
    maxBurstFailures: Math.max(1, Math.floor(queries * BURST_FAILURE_TOLERANCE)),
    maxAnonPercent: MAX_ANON_PERCENT,
    warnUsedPercent: WARN_USED_PERCENT,
    returnTolerance: RETURN_TOLERANCE,
  };
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** The memory object from an `/api/echo` answer, or null when absent. */
export function memoryOf(echo) {
  const memory = echo && typeof echo === "object" ? echo.memory : null;
  return memory && typeof memory === "object" ? memory : null;
}

/**
 * Baseline assertions: the image must carry the explicit V8 heap cap and the
 * browser-recycle counters the gate reasons about. A build without them cannot
 * be graded — that is a real regression, not a transient miss.
 */
export function evaluateBaseline(memory) {
  const problems = [];
  if (!memory) return { problems: ["/api/echo carried no memory object"] };
  if (memory.heapCapOk !== true) {
    problems.push(
      `the image's V8 heap cap is NOT in force (heapLimitBytes=${memory.heapLimitBytes ?? "?"}, cap=${memory.heapCapBytes ?? "?"}) — start the app with --max-old-space-size=2048`,
    );
  }
  if (num(memory.uptimeSeconds) == null) {
    problems.push("/api/echo carried no uptimeSeconds");
  }
  return { problems };
}

/** The gate's own comparison: anonymous memory vs the published ceiling. */
export function memoryBudgetOf(memory, config = {}) {
  const limitBytes = num(memory?.limitBytes);
  const anonBytes = num(memory?.anonBytes);
  const maxAnonPercent = config.maxAnonPercent ?? MAX_ANON_PERCENT;
  const budget =
    limitBytes != null && limitBytes > 0
      ? Math.round((limitBytes * maxAnonPercent) / 100)
      : null;
  return {
    measured: anonBytes,
    budget,
    limitBytes,
    anonPercent: num(memory?.anonPercent),
    usedPercent: num(memory?.usedPercent),
    maxAnonPercent,
  };
}

/**
 * Post-burst verdict. Both directions are pinned by tests: a sample under the
 * ceiling returns no problems (PASS); one at or above it returns a problem
 * naming the arithmetic (FAIL).
 */
export function evaluatePostBurst({ before, after, burst, config = {} }) {
  const problems = [];
  const warnings = [];
  const memory = after && typeof after === "object" ? after : null;
  if (!memory) {
    return { problems: ["/api/echo carried no memory object after the burst"], warnings, numbers: null };
  }
  const maxBurstFailures = config.maxBurstFailures ?? 1;
  const maxAnonPercent = config.maxAnonPercent ?? MAX_ANON_PERCENT;
  const warnUsedPercent = config.warnUsedPercent ?? WARN_USED_PERCENT;

  if (burst && num(burst.failed) != null && burst.failed > maxBurstFailures) {
    problems.push(
      `${burst.failed}/${burst.answered + burst.failed} burst queries failed (tolerance ${maxBurstFailures}) — the fan-out did not run cleanly`,
    );
  }
  const upBefore = num(before?.uptimeSeconds);
  const upAfter = num(memory.uptimeSeconds);
  if (upBefore != null && upAfter != null && !(upAfter >= upBefore)) {
    problems.push(
      `the process restarted during the burst (uptime ${upBefore}s -> ${upAfter}s) — the OOM signature`,
    );
  }
  if (memory.heapCapOk !== true) {
    problems.push(`heap cap missing (heapLimitBytes=${memory.heapLimitBytes ?? "?"})`);
  }
  const numbers = memoryBudgetOf(memory, config);
  if (numbers.anonPercent != null && numbers.anonPercent >= maxAnonPercent) {
    problems.push(
      `cgroup anonymous memory ${numbers.anonPercent.toFixed(2)}% >= ${maxAnonPercent}% (${numbers.measured ?? "?"} B of ${numbers.limitBytes ?? "?"} B, budget ${numbers.budget ?? "?"} B)`,
    );
  }
  if (burst && burst.failed > 0 && burst.failed <= maxBurstFailures) {
    warnings.push(
      `${burst.failed}/${burst.answered + burst.failed} burst queries were transient misses — memory sample still valid`,
    );
  }
  if (numbers.usedPercent != null && numbers.usedPercent >= warnUsedPercent) {
    warnings.push(
      `cgroup memory.current ${numbers.usedPercent.toFixed(2)}% (page cache included, reclaimable) — watch, not fatal`,
    );
  }
  return { problems, warnings, numbers };
}

/** Return-to-baseline assertion (only when --settle-ms is requested). */
export function evaluateSettled({ before, settled, config = {} }) {
  const problems = [];
  const memory = settled && typeof settled === "object" ? settled : null;
  if (!memory) return { problems: ["/api/echo carried no memory object after settling"] };
  const maxAnonPercent = config.maxAnonPercent ?? MAX_ANON_PERCENT;
  const tolerance = config.returnTolerance ?? RETURN_TOLERANCE;
  const numbers = memoryBudgetOf(memory, config);
  if (numbers.anonPercent != null && numbers.anonPercent >= maxAnonPercent) {
    problems.push(
      `settled cgroup anonymous memory ${numbers.anonPercent.toFixed(2)}% >= ${maxAnonPercent}%`,
    );
  }
  const baselineAnon = num(before?.anonBytes);
  const settledAnon = num(memory.anonBytes);
  if (baselineAnon != null && settledAnon != null && baselineAnon > 0) {
    const ratio = settledAnon / baselineAnon;
    if (ratio > 1 + tolerance) {
      problems.push(
        `settled anonymous memory ${settledAnon} B is ${((ratio - 1) * 100).toFixed(1)}% above the ${baselineAnon} B baseline (tolerance ${(tolerance * 100).toFixed(0)}%)`,
      );
    }
    return { problems, ratio, baselineAnon, settledAnon };
  }
  return { problems, ratio: null, baselineAnon, settledAnon };
}

/**
 * Machine-readable gate result for the deploy-attempt ledger. The mapper reads
 * `measured`/`budget`/`problems` from here when the memory gate is the failed
 * step, so the published comparison is the memory one and never page weight.
 */
export function buildResultDocument({
  config = {},
  status,
  problems = [],
  warnings = [],
  baseline = null,
  post = null,
  burst = null,
  settled = null,
  error = null,
}) {
  const numbers = post ? memoryBudgetOf(post, config) : null;
  return {
    gate: GATE_LABEL,
    status,
    measured: numbers?.measured ?? null,
    budget: numbers?.budget ?? null,
    anon_percent: numbers?.anonPercent ?? null,
    used_percent: numbers?.usedPercent ?? null,
    limit_bytes: numbers?.limitBytes ?? null,
    baseline_anon_bytes: num(baseline?.anonBytes),
    answered: burst?.answered ?? null,
    failed: burst?.failed ?? null,
    queries: config.queries ?? null,
    concurrency: config.concurrency ?? null,
    heap_cap_ok: post?.heapCapOk === true,
    uptime_before: num(baseline?.uptimeSeconds),
    uptime_after: num(post?.uptimeSeconds),
    settled_ratio: settled?.ratio ?? null,
    problems,
    warnings,
    error: error ?? null,
    base: config.base ?? null,
    recorded_at: new Date().toISOString(),
  };
}
