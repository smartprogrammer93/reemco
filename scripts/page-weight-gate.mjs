#!/usr/bin/env node
/**
 * REEA-1303 — build-time served-document weight gate.
 *
 * The first-card p75 budget was chased across REEA-1275 → 1280 → 1284 → 1286 →
 * 1299: each ticket trimmed a few hundred KB, measured, and handed the next
 * ticket a still-too-heavy document. The recurring class is a served results
 * document whose bytes grow (or whose stylesheet is duplicated) with nothing in
 * the build stopping it. This gate stops it BEFORE a push reaches the box.
 *
 * What it measures (deterministic, offline):
 *   Render `/results?q=iphone+17+pro` (EN, 375 viewport — viewport is a client
 *   property; the document bytes are the same) from a real production build in
 *   a real `next start` process, then read the served HTML. The retailer fan-out
 *   is replaced by a committed Shopify-shaped fixture
 *   (scripts/page-weight-fixture.cjs) loaded with `node --require`, and the
 *   browser-clearance / relay tiers are explicitly off, so no live retailer hop
 *   happens and the offer data cannot drift the number. This measures the
 *   shell/document (stylesheet copies, layout, card markup), not live p75 —
 *   live latency belongs to QA and REEA-1302.
 *
 * Fails (exit 1) when either:
 *   1. the served document exceeds BUDGET_BYTES (700,000 B); derivation and the
 *      published number are in README > Deploy gate — page-weight budget; or
 *   2. the same inline stylesheet appears as more than one `<style>` element,
 *      or the app stylesheet appears more than MAX_APP_SHEET_COPIES times in
 *      the raw document (the documented ceiling: the layout's document copy
 *      plus the two RSC copies the current streaming architecture emits).
 *
 * Usage:
 *   node scripts/page-weight-gate.mjs            # build if needed, then gate
 *   node scripts/page-weight-gate.mjs --skip-build   # reuse an existing .next
 *   node scripts/page-weight-gate.mjs --document /tmp/doc.html  # audit a file
 *   node scripts/page-weight-gate.mjs --base http://127.0.0.1:3000  # audit a server
 *   node scripts/page-weight-gate.mjs --simulate-dup   # negative control (self-test)
 *
 * Output: a canonical `PAGE_WEIGHT:` line on stdout (machine-readable) plus the
 * reason on failure. Exit 0 = pass, 1 = budget/duplicate regression, 2 = the
 * gate could not measure (build/start failure — treat as red, never green).
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const FIXTURE = path.join(HERE, "page-weight-fixture.cjs");
const RESULTS_PATH = "/results?q=iphone+17+pro";
/** REEA-1392 — machine-readable gate result for the deploy failure ledger. */
const RESULT_FILE = process.env.PAGE_WEIGHT_RESULT_FILE ?? path.join(REPO_ROOT, "page-weight-result.json");

/**
 * Published ceiling. Keep in sync with README > Deploy gate — page-weight budget.
 *
 * REEA-1395 / CEO decision recorded on REEA-1370 (2026-11-29): raised
 * 640,000 -> 700,000 B as a recorded, time-boxed exception for the frozen Mizan
 * Warm batch — the approved token sheet grew the app stylesheet 104,126 ->
 * 130,266 B, tripled in the document. The debt is owned on REEA-1395:
 * externalize the inline stylesheet and return this to 640,000 B next window.
 * This gate measures the deterministic fixture route `/results?q=iphone+17+pro`,
 * NOT the live shopper document (live measured 699,990 B on `bd6a9793`); state
 * both when reporting a pass so the route is never implied to be the live page.
 */
export const BUDGET_BYTES = Number(process.env.PAGE_WEIGHT_BUDGET_BYTES ?? 700_000);
/**
 * Document copy + the two RSC copies the current streaming architecture emits.
 * REEA-1290 measured this as the accepted delivery shape (stripping the two RSC
 * copies saved only 5-8 ms client-side, so the sheet was shrunk instead). A
 * fourth copy is the regression this ceiling catches.
 */
export const MAX_APP_SHEET_COPIES = Number(process.env.PAGE_WEIGHT_MAX_COPIES ?? 3);

const args = process.argv.slice(2);
function argValue(name) {
  const at = args.indexOf(name);
  return at >= 0 && at + 1 < args.length ? args[at + 1] : "";
}
const SKIP_BUILD = args.includes("--skip-build");
const SIMULATE_DUP = args.includes("--simulate-dup");
const DOCUMENT_FILE = argValue("--document");
const BASE_ARG = argValue("--base");

const REQUEST_HEADERS = {
  accept: "text/html",
  "accept-language": "en-KW,en;q=0.9",
  cookie: "rc_locale=en; rc_market=KW",
  "cache-control": "no-cache",
};

function log(line) {
  process.stdout.write(`${line}\n`);
}
function fail(line) {
  process.stderr.write(`::error::${line}\n`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function run(command, commandArgs, env, label) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, {
      cwd: REPO_ROOT,
      env,
      stdio: ["ignore", "inherit", "inherit"],
    });
    child.on("error", reject);
    child.on("exit", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${label} exited ${code ?? signal}`));
    });
  });
}

async function buildArtifact() {
  if (SKIP_BUILD && existsSync(path.join(REPO_ROOT, ".next", "BUILD_ID"))) {
    log("PAGE_WEIGHT: build=reused (.next present, --skip-build)");
    return;
  }
  log("PAGE_WEIGHT: build=start");
  await run(
    process.execPath,
    [path.join(REPO_ROOT, "node_modules", "next", "dist", "bin", "next"), "build"],
    {
      ...process.env,
      BROWSER_CLEARANCE: "off",
      CLEARANCE_RELAY: "off",
      KV_REST_API_URL: "",
      KV_REST_API_TOKEN: "",
    },
    "next build",
  );
}

async function waitForServer(base, timeoutMs = 90_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`${base}/robots.txt`, { signal: AbortSignal.timeout(3_000) });
      if (res.status === 200) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`next start did not become ready on ${base} within ${timeoutMs} ms`);
}

async function startServer(port, cacheDir) {
  const child = spawn(
    process.execPath,
    [
      path.join(REPO_ROOT, "node_modules", "next", "dist", "bin", "next"),
      "start",
      "-H",
      "127.0.0.1",
      "-p",
      String(port),
    ],
    {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        BROWSER_CLEARANCE: "off",
        CLEARANCE_RELAY: "off",
        KV_REST_API_URL: "",
        KV_REST_API_TOKEN: "",
        COLLECT_CACHE_DIR: path.join(cacheDir, "collect"),
        EVENTS_DIR: path.join(cacheDir, "events"),
        // REEA-1475 — the Xcite lane now rides its own HTTP/2 transport, which
        // calls undici's fetch directly and would therefore bypass the
        // `globalThis.fetch` fixture above: live Xcite offers would leak real
        // bytes into a document this gate promises is deterministic. Off
        // returns every host to the platform fetch, so the measurement stays a
        // function of the checked-out code.
        REEMCO_XCITE_H2: "off",
        NODE_OPTIONS: `--require ${FIXTURE}`,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  child.stdout.on("data", (d) => (output += d.toString()));
  child.stderr.on("data", (d) => (output += d.toString()));
  const base = `http://127.0.0.1:${port}`;
  try {
    await waitForServer(base);
  } catch (err) {
    child.kill("SIGTERM");
    throw new Error(`${err.message}\n--- next start output ---\n${output.slice(-2000)}`);
  }
  return { child, base };
}

async function fetchDocument(base) {
  const res = await fetch(`${base}${RESULTS_PATH}`, {
    headers: REQUEST_HEADERS,
    signal: AbortSignal.timeout(90_000),
    redirect: "follow",
  });
  if (!res.ok) throw new Error(`GET ${RESULTS_PATH} answered ${res.status}`);
  return await res.text();
}

/** The app stylesheet is the inline `<style>` carrying the design tokens. */
function appStyleOf(html) {
  const re = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let match;
  const blocks = [];
  while ((match = re.exec(html))) blocks.push(match[1]);
  const app = blocks.filter((css) => css.includes("--rc-ink"));
  return { blocks, app };
}

/**
 * A fingerprint that survives the RSC text-chunk JSON escaping: take the first
 * slice of the app sheet that contains no character JSON escaping rewrites.
 */
function fingerprintOf(css) {
  const safe = css.slice(0, 600).replace(/["\\<>\n\r\t]/g, "");
  return safe.slice(0, 160);
}

function analyse(html, { simulateDup = false } = {}) {
  let document = html;
  const { blocks, app } = appStyleOf(document);
  if (simulateDup && app.length > 0) {
    // Negative control: append the app sheet as a second inline <style>, the
    // shape a re-introduced `inlineCss` precedence resource produces.
    document += `<style>${app[0]}</style>`;
  }

  const bytes = Buffer.byteLength(document, "utf8");
  const styled = appStyleOf(document);

  const byHash = new Map();
  for (const css of styled.blocks) {
    const hash = createHash("sha256").update(css).digest("hex");
    byHash.set(hash, (byHash.get(hash) ?? 0) + 1);
  }
  const duplicateInline = [...byHash.values()].some((n) => n > 1);

  const appCss = styled.app[0] ?? app[0] ?? "";
  const fingerprint = appCss ? fingerprintOf(appCss) : "";
  const appCopies = fingerprint ? document.split(fingerprint).length - 1 : 0;
  const cards = (document.match(/<article[^>]*\bresult-card\b/g) ?? []).length;

  return {
    bytes,
    styleTags: styled.blocks.length,
    duplicateInline,
    appStyleBytes: Buffer.byteLength(appCss, "utf8"),
    appCopies,
    fingerprint,
    cards,
  };
}

function verdict(result) {
  const problems = [];
  if (result.bytes > BUDGET_BYTES) {
    problems.push(
      `served document ${result.bytes} B exceeds the ${BUDGET_BYTES} B budget by ${result.bytes - BUDGET_BYTES} B`,
    );
  }
  if (result.duplicateInline) {
    problems.push("the same inline stylesheet appears in more than one <style> element");
  }
  if (result.appCopies === 0) {
    problems.push("no app stylesheet found in the document (unstyled serve)");
  } else if (result.appCopies > MAX_APP_SHEET_COPIES) {
    problems.push(
      `the app stylesheet appears ${result.appCopies}x (ceiling ${MAX_APP_SHEET_COPIES}: document copy + RSC copies)`,
    );
  }
  return problems;
}

function record(result, problems, source) {
  log(
    `PAGE_WEIGHT: bytes=${result.bytes} budget=${BUDGET_BYTES} style_tags=${result.styleTags} ` +
      `app_sheet_bytes=${result.appStyleBytes} app_copies=${result.appCopies} cards=${result.cards} ` +
      `source=${source} status=${problems.length === 0 ? "PASS" : "FAIL"}`,
  );
  for (const p of problems) fail(p);
  // REEA-1392 — a machine-readable result beside the human line, so the deploy
  // workflow's failure path can record the gate + measured-vs-budget numbers in
  // the ledger (`deploy-ledger.sh record-attempt`) instead of leaving the
  // reason in CI logs only.
  try {
    writeFileSync(
      RESULT_FILE,
      JSON.stringify(
        {
          gate: "Page-weight budget gate (REEA-1303)",
          status: problems.length === 0 ? "PASS" : "FAIL",
          bytes: result.bytes,
          budget: BUDGET_BYTES,
          problems,
          source,
          recorded_at: new Date().toISOString(),
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );
  } catch {
    /* a result file must never turn a green gate red */
  }
  return problems.length === 0 ? 0 : 1;
}

async function main() {
  if (DOCUMENT_FILE) {
    const html = readFileSync(DOCUMENT_FILE, "utf8");
    const result = analyse(html, { simulateDup: SIMULATE_DUP });
    return record(result, verdict(result), DOCUMENT_FILE);
  }

  if (BASE_ARG) {
    const html = await fetchDocument(BASE_ARG.replace(/\/$/, ""));
    const result = analyse(html, { simulateDup: SIMULATE_DUP });
    return record(result, verdict(result), BASE_ARG);
  }

  await buildArtifact();
  const cacheDir = mkdtempSync(path.join(tmpdir(), "reemco-page-weight-"));
  let child = null;
  try {
    const port = await freePort();
    ({ child } = await startServer(port, cacheDir));
    const base = `http://127.0.0.1:${port}`;
    const html = await fetchDocument(base);
    const result = analyse(html, { simulateDup: SIMULATE_DUP });
    return record(result, verdict(result), base);
  } finally {
    if (child) child.kill("SIGTERM");
    rmSync(cacheDir, { recursive: true, force: true });
  }
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    fail(`page-weight gate could not measure: ${err.message}`);
    process.exit(2);
  });
