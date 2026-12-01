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
 *   1. the served document exceeds BUDGET_BYTES (640,000 B); derivation and the
 *      published number are in README > Deploy gate — page-weight budget; or
 *   2. the stylesheet delivery regresses: no stylesheet is referenced at all
 *      (unstyled serve), the same inline `<style>` body appears more than once,
 *      the same stylesheet href is referenced by more than one `<link>`, or an
 *      inline-delivery document carries more than MAX_APP_SHEET_COPIES copies
 *      of the app sheet (the legacy inline ceiling).
 *
 * REEA-1395 — the app sheet is now a content-hashed static asset referenced by
 * one `<link>` (external delivery) instead of an inline `<style>` body. The
 * gate therefore accepts both shapes and still catches a re-inline regression:
 * an external document must reference the sheet, carry no `--rc-ink:` body, and
 * must not repeat a href; an inline document keeps the REEA-1290 copy ceiling.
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
 * REEA-1303 published 640,000 B against a 603,798 B deterministic fixture.
 * REEA-1370/RREA-1393 raised it to 700,000 B as a recorded, time-boxed
 * exception for the frozen Mizan Warm batch, because the approved token sheet
 * grew the app stylesheet to ~137 KB and the inline delivery tripled it in the
 * document (670,290 B). REEA-1395 paid that back: the sheet is a content-hashed
 * static asset referenced by one <link>, so the deterministic fixture document
 * measured 213,529 B on the change. The published ceiling returns to 640,000 B
 * — the exception is removed, not lowered.
 * This gate measures the deterministic fixture route `/results?q=iphone+17+pro`,
 * NOT the live shopper document; state both when reporting a pass so the route
 * is never implied to be the live page.
 */
export const BUDGET_BYTES = Number(process.env.PAGE_WEIGHT_BUDGET_BYTES ?? 640_000);
/**
 * Legacy inline-delivery ceiling: document copy + the two RSC copies the
 * streaming architecture emitted (REEA-1290). REEA-1395 moved the sheet to an
 * external <link>, so this only bites when a document re-inlines it; the
 * external path is policed by the duplicate-href and no-body checks instead.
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

/** Inline `<style>` bodies (the pre-1395 delivery shape). */
function inlineStylesOf(html) {
  const re = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let match;
  const blocks = [];
  while ((match = re.exec(html))) blocks.push(match[1]);
  return blocks;
}

/**
 * REEA-1395 — same-origin stylesheet hrefs from `<link rel="stylesheet">`.
 * Attribute order is not guaranteed, so rel and href are read per tag. Only
 * stylesheet links count; `preload`/`modulepreload` links are not references.
 */
function stylesheetLinksOf(html) {
  const refs = [];
  const re = /<link\b[^>]*>/gi;
  let match;
  while ((match = re.exec(html))) {
    const tag = match[0];
    const rel = /\brel\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1]?.toLowerCase();
    if (rel !== "stylesheet") continue;
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (href) refs.push(href);
  }
  return refs;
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
  const initialInlineApp = inlineStylesOf(document).filter((css) => css.includes("--rc-ink:"));
  const initialLinks = stylesheetLinksOf(document);
  if (simulateDup) {
    // Negative control: re-emit the sheet the way a regression would — a
    // second inline <style> for inline delivery, a second <link> for external
    // delivery.
    if (initialInlineApp.length > 0) document += `<style>${initialInlineApp[0]}</style>`;
    else if (initialLinks.length > 0) document += `<link rel="stylesheet" href="${initialLinks[0]}"/>`;
  }

  const bytes = Buffer.byteLength(document, "utf8");
  const blocks = inlineStylesOf(document);
  const inlineApp = blocks.filter((css) => css.includes("--rc-ink:"));
  const links = stylesheetLinksOf(document);

  const byHash = new Map();
  for (const css of blocks) {
    const hash = createHash("sha256").update(css).digest("hex");
    byHash.set(hash, (byHash.get(hash) ?? 0) + 1);
  }
  const duplicateInline = [...byHash.values()].some((n) => n > 1);
  const duplicateLink = links.length !== new Set(links).size;

  const appCss = inlineApp[0] ?? "";
  const fingerprint = appCss ? fingerprintOf(appCss) : "";
  const appCopies = fingerprint ? document.split(fingerprint).length - 1 : 0;
  const delivery = inlineApp.length > 0 ? "inline" : links.length > 0 ? "external" : "none";
  const cards = (document.match(/<article[^>]*\bresult-card\b/g) ?? []).length;

  return {
    bytes,
    styleTags: blocks.length,
    duplicateInline,
    duplicateLink,
    delivery,
    sheetLinks: links.length,
    inlineSheetBytes: Buffer.byteLength(appCss, "utf8"),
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
  if (result.delivery === "none") {
    problems.push("no stylesheet referenced in the document (unstyled serve)");
  }
  if (result.duplicateInline) {
    problems.push("the same inline stylesheet appears in more than one <style> element");
  }
  if (result.duplicateLink) {
    problems.push(
      `the same stylesheet href is referenced by more than one <link> (${result.sheetLinks} stylesheet links)`,
    );
  }
  if (result.delivery === "inline" && result.appCopies > MAX_APP_SHEET_COPIES) {
    problems.push(
      `the inline app stylesheet appears ${result.appCopies}x (ceiling ${MAX_APP_SHEET_COPIES}: document copy + RSC copies)`,
    );
  }
  return problems;
}

function record(result, problems, source) {
  log(
    `PAGE_WEIGHT: bytes=${result.bytes} budget=${BUDGET_BYTES} style_tags=${result.styleTags} ` +
      `app_sheet_bytes=${result.inlineSheetBytes} app_copies=${result.appCopies} delivery=${result.delivery} ` +
      `sheet_links=${result.sheetLinks} cards=${result.cards} ` +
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
          delivery: result.delivery,
          sheet_links: result.sheetLinks,
          inline_sheet_bytes: result.inlineSheetBytes,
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
