/**
 * Top-500 catalog-search scorecard (Recovery Plan §3.1, §5.3 item 2).
 *
 * Reads the PM's fixed query list (`docs/queries/top500.csv`), calls the
 * catalog search API once per row, and posts the two acceptance numbers:
 * the zero-result rate and the server p75 latency. Two concurrent requests
 * at most; the catalog read is cheap (no retailer fetch), so the run is a
 * few seconds and does not touch a retailer.
 *
 *   node scripts/search-scorecard.mjs [base-url] [--limit=N]
 *
 * Writes a JSON report next to the run (or to stdout with --json).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fetchWithThrottleRetry } from "./smoke-http.mjs";

const BASE = process.argv.find((arg) => arg.startsWith("http")) ?? "https://ns539626.ip-144-217-72.net";
const LIMIT_ARG = process.argv.find((arg) => arg.startsWith("--limit="));
const LIMIT = LIMIT_ARG ? Number(LIMIT_ARG.split("=")[1]) : 500;
const JSON_OUT = process.argv.includes("--json");

function rows() {
  const csv = readFileSync(resolve(process.cwd(), "docs/queries/top500.csv"), "utf8");
  return csv
    .trim()
    .split("\n")
    .slice(1)
    .map((line) => {
      const columns = line.split(",");
      return { rank: Number(columns[0]), query: columns[1], language: columns[2] };
    })
    .filter((row) => row.query.trim().length > 0)
    .slice(0, LIMIT);
}

async function search(query) {
  const started = performance.now();
  const url = `${BASE}/api/catalog/search?q=${encodeURIComponent(query)}`;
  const res = await fetchWithThrottleRetry(
    url,
    () => ({
      headers: { "user-agent": "Reemco-Fullstack/1.0 (search scorecard)" },
      signal: AbortSignal.timeout(30000),
    }),
    { log: () => {} },
  );
  const elapsed = performance.now() - started;
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return {
    status: res.status,
    elapsed,
    ok: body?.ok === true,
    total: body?.total ?? 0,
    intent: body?.intent ?? null,
    resolved: body?.resolved ?? null,
    timingMs: typeof body?.timingMs === "number" ? body.timingMs : null,
    error: body?.error ?? null,
  };
}

function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round(sorted[index] * 10) / 10;
}

const list = rows();
const results = new Array(list.length);
let cursor = 0;

// One worker paced under the app's per-IP page gate (60/min), so the run is
// the measurement, not a throttle sample. A 429 is retried by the shared
// throttle helper before it counts as a failure.
async function worker() {
  while (cursor < list.length) {
    const index = cursor++;
    const row = list[index];
    try {
      results[index] = { ...row, ...(await search(row.query)) };
    } catch (error) {
      results[index] = { ...row, status: 0, elapsed: 0, ok: false, total: 0, error: String(error) };
    }
    await new Promise((done) => setTimeout(done, 1200));
  }
}

await worker();

const successes = results.filter((row) => row.ok && row.status === 200);
const failures = results.filter((row) => !row.ok || row.status !== 200);
const zero = successes.filter((row) => row.total === 0);
const latencies = successes.map((row) => row.elapsed);
const serverLatencies = successes
  .map((row) => row.timingMs)
  .filter((value) => typeof value === "number");
// The zero rate is a share of the queries the search actually answered; a
// throttled row is not a zero, and counting it as one would misstate the shelf.
const zeroRate = successes.length === 0 ? null : Math.round((zero.length / successes.length) * 1000) / 10;
const p75 = percentile(latencies, 75);
const p50 = percentile(latencies, 50);
const serverP75 = percentile(serverLatencies, 75);
const serverP50 = percentile(serverLatencies, 50);

const report = {
  generatedAt: new Date().toISOString(),
  base: BASE,
  queries: results.length,
  answered: successes.length,
  failures: failures.length,
  zeroResults: zero.length,
  zeroResultRatePct: zeroRate,
  latencyMs: { p50, p75, serverP50, serverP75 },
  acceptance: {
    zeroRateUnder10Pct: zeroRate !== null && zeroRate < 10,
    p75Under1500Ms: serverP75 !== null && serverP75 < 1500,
    p75Under600MsTarget: serverP75 !== null && serverP75 < 600,
  },
  zeroQueries: zero.map((row) => row.query),
  failedQueries: failures.map((row) => ({ query: row.query, status: row.status, error: row.error })),
  rows: results,
};

if (JSON_OUT) {
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} else {
  const out = resolve(process.cwd(), "docs/queries/search-scorecard.json");
  writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`catalog search scorecard — ${results.length} queries on ${BASE}`);
  console.log(`zero results: ${zero.length} (${zeroRate}%)`);
  console.log(`latency p50 ${p50} ms · p75 ${p75} ms`);
  console.log(`acceptance: zero<10% ${report.acceptance.zeroRateUnder10Pct ? "PASS" : "FAIL"}, p75<1.5s ${report.acceptance.p75Under1500Ms ? "PASS" : "FAIL"}, p75<600ms ${report.acceptance.p75Under600MsTarget ? "PASS" : "FAIL"}`);
  console.log(`report: ${out}`);
}
