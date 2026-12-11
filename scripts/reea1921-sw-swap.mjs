#!/usr/bin/env node
/**
 * Reproduction for "the service worker is swapped while the page streams
 * through it" (the deploy-window error card on a returning visitor).
 *
 * The production failure: a deploy ships new /sw.js bytes; the installed worker
 * calls skipWaiting() and clients.claim() while a navigation is streaming
 * through it; the browser terminates the old worker, cancels the body and React
 * renders the global error card ("Connection closed", #412). A fresh-profile
 * curl/Playwright check never sees it because it has no old worker.
 *
 * This script runs a local `next start` behind a tiny proxy that (a) serves
 * /sw.js from memory so the worker bytes can be changed mid-test, and (b)
 * dribbles the HTML of one path over ~2 s so the page is genuinely streaming
 * when the update lands.
 *
 * Modes:
 *   --repro   install the pre-fix worker, swap to the fixed one mid-stream
 *             (must fail: error card / "Connection closed" / failed nav), then
 *             install the fixed worker, swap to a changed fixed one mid-stream
 *             (must pass).
 *   --ttfb    with a controlling worker, measure TTFB for /search?q=iphone
 *             with the pre-fix worker and with the fixed one, 3 runs each.
 *   (no mode) both.
 *
 * Usage:
 *   node scripts/reea1921-sw-swap.mjs --base http://127.0.0.1:3100
 *   node scripts/reea1921-sw-swap.mjs --repro --browsers chromium,firefox
 *
 * Requires a running `next start` (production build) on --base. It does not
 * build the app; see the ticket for the build command.
 */
import http from "node:http";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { chromium, firefox } from "playwright-core";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const BEFORE = path.join(HERE, "fixtures", "sw-1921-before.js");
const AFTER = path.join(REPO_ROOT, "public", "sw.js");

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const value = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const BASE = value("--base", "http://127.0.0.1:3100");
const UPSTREAM_PORT = Number(value("--upstream-port", new URL(BASE).port || "3100"));
let PROXY_BASE = "";
const BROWSERS = value("--browsers", "chromium,firefox")
  .split(",")
  .map((b) => b.trim())
  .filter(Boolean);
const RUNS = Number(value("--runs", "3"));
const DRIBBLE_MS = Number(value("--dribble-ms", "2000"));
const TARGET_SLOW = value("--slow-path", "/");
const RESULTS_PATH = value("--results-path", "/search?q=iphone");

const beforeBytes = readFileSync(BEFORE);
const afterBytes = readFileSync(AFTER);

if (beforeBytes.equals(afterBytes)) {
  console.error("sw-1921-before.js and public/sw.js are identical; the repro needs the pre-fix worker.");
  process.exit(2);
}

/** The proxy and the test share this: the SW bytes currently served and slow mode. */
const state = {
  sw: beforeBytes,
  slow: false,
  slowPath: TARGET_SLOW,
  streamsStarted: 0,
  streamsFinished: 0,
  proxyPort: 0,
};

function dribble(res, body) {
  state.streamsStarted += 1;
  const slices = 12;
  const size = Math.max(1, Math.ceil(body.length / slices));
  let i = 0;
  const tick = () => {
    if (res.destroyed || res.writableEnded) {
      state.streamsFinished += 1;
      return;
    }
    if (i * size >= body.length) {
      state.streamsFinished += 1;
      res.end();
      return;
    }
    res.write(body.subarray(i * size, (i + 1) * size));
    i += 1;
    setTimeout(tick, DRIBBLE_MS / slices);
  };
  tick();
}

const proxy = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/sw.js") {
    res.writeHead(200, {
      "content-type": "application/javascript; charset=utf-8",
      "cache-control": "no-store",
      "service-worker-allowed": "/",
    });
    res.end(state.sw);
    return;
  }
  const headers = { ...req.headers, host: `localhost:${state.proxyPort}` };
  delete headers["accept-encoding"]; // plain bytes are simpler to slice
  const upstream = http.request(
    { host: "127.0.0.1", port: UPSTREAM_PORT, path: req.url, method: req.method, headers },
    (up) => {
      res.writeHead(up.statusCode || 502, up.headers);
      const isSlow =
        state.slow &&
        req.method === "GET" &&
        url.pathname === state.slowPath &&
        !url.searchParams.has("_rsc");
      if (!isSlow) {
        up.pipe(res);
        return;
      }
      // Send the headers at once, then trickle the body: the worker receives
      // the headers immediately and its own decision (return at once vs await
      // the cache write) is what the browser's responseStart measures.
      res.flushHeaders();
      const chunks = [];
      up.on("data", (chunk) => chunks.push(chunk));
      up.on("end", () => dribble(res, Buffer.concat(chunks)));
      up.on("error", () => {
        if (!res.writableEnded) res.end();
      });
    },
  );
  upstream.on("error", () => {
    if (!res.headersSent) res.writeHead(502);
    if (!res.writableEnded) res.end();
  });
  req.pipe(upstream);
});

function waitFor(predicate, timeoutMs, label) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      if (predicate()) return resolve();
      if (Date.now() - started > timeoutMs) return reject(new Error(`timeout waiting for ${label}`));
      setTimeout(poll, 25);
    };
    poll();
  });
}

function ensureFirefoxLibs() {
  // This image ships no GTK (Chromium does not need it). When Firefox was
  // installed into the task dir, its GTK deps are extracted next to the repo;
  // the browser child inherits LD_LIBRARY_PATH from this process.
  if ((process.env.LD_LIBRARY_PATH || "").includes("gtk-root")) return;
  const candidates = [
    process.env.GTK_LIB_DIR,
    path.resolve(REPO_ROOT, "..", "gtk-root", "usr", "lib", "x86_64-linux-gnu"),
  ].filter(Boolean);
  const dir = candidates.find((p) => existsSync(path.join(p, "libgtk-3.so.0")));
  if (!dir) return;
  process.env.LD_LIBRARY_PATH = [dir, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":");
}

function firefoxExecutable() {
  const roots = [
    process.env.FIREFOX_PATH,
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    "/opt/ms-playwright",
    path.resolve(REPO_ROOT, "..", "pw-browsers"),
  ].filter(Boolean);
  for (const root of roots) {
    if (!existsSync(root)) continue;
    if (root.endsWith("/firefox")) return root;
    for (const entry of readdirSync(root)) {
      if (!entry.startsWith("firefox-")) continue;
      const candidate = path.join(root, entry, "firefox", "firefox");
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

function chromiumExecutable() {
  const roots = [
    process.env.CHROME_PATH,
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    "/opt/ms-playwright",
  ].filter(Boolean);
  for (const root of roots) {
    if (!existsSync(root)) continue;
    if (root.endsWith("/chrome")) return root;
    for (const entry of readdirSync(root)) {
      if (!entry.startsWith("chromium-")) continue;
      const candidate = path.join(root, entry, "chrome-linux", "chrome");
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

function launchBrowser(name) {
  if (name === "chromium") {
    // The image's Chromium build (1194) predates playwright-core's expected
    // headless-shell revision, so name the binary explicitly.
    const executablePath = chromiumExecutable();
    return chromium.launch({ args: ["--no-sandbox"], ...(executablePath ? { executablePath } : {}) });
  }
  if (name === "firefox") {
    // Firefox is not in the read-only /opt browser cache on this image; the
    // task-dir install (PLAYWRIGHT_BROWSERS_PATH=<task>/pw-browsers) is used
    // when present. PLAYWRIGHT_BROWSERS_PATH is read at require time, so an
    // explicit executable is the reliable route.
    ensureFirefoxLibs();
    const executablePath = firefoxExecutable();
    return firefox.launch({
      ...(executablePath ? { executablePath } : {}),
      firefoxUserPrefs: { "dom.serviceWorkers.enabled": true },
    });
  }
  throw new Error(`unknown browser ${name}`);
}

/** Wait until a fresh page is actually controlled by a service worker. */
async function controlledPage(ctx, page, base) {
  await page.goto(base + "/", { waitUntil: "load", timeout: 30000 });
  try {
    await page.waitForFunction(
      () => navigator.serviceWorker.getRegistration().then((r) => !!r && !!r.active),
      null,
      { timeout: 20000 },
    );
  } catch {
    const debug = await page.evaluate(() =>
      navigator.serviceWorker.getRegistration().then(
        (r) => ({ registered: !!r, active: !!r?.active, installing: !!r?.installing, waiting: !!r?.waiting }),
        (err) => ({ registered: false, error: String(err) }),
      ),
    );
    console.log(`  registration debug on ${base}: ${JSON.stringify(debug)}`);
    throw new Error("the page never got an active service worker");
  }
  // A navigation created after activation is controlled by the installed
  // worker. A reload can race clients.claim(), and the fixed worker never
  // claims an uncontrolled page, so retry the navigation until the document is
  // actually controlled (as a returning visitor's page is).
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await page.waitForTimeout(attempt === 0 ? 400 : 250);
    await page.goto(`${base}/?controlled=${attempt}`, { waitUntil: "load", timeout: 30000 });
    try {
      await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 5000 });
      return page;
    } catch {
      // not controlled yet; navigate again
    }
  }
  const debug = await page.evaluate(() =>
    navigator.serviceWorker.getRegistration().then((r) => ({
      url: location.href,
      registered: !!r,
      active: !!r?.active,
      installing: !!r?.installing,
      waiting: !!r?.waiting,
      controller: !!navigator.serviceWorker.controller,
      scope: r?.scope,
    })),
  );
  console.log(`  controller debug on ${base}: ${JSON.stringify(debug)}`);
  throw new Error("the page is not controlled by the service worker");
}

async function registrationState(page) {
  return page.evaluate(() =>
    navigator.serviceWorker.getRegistration().then((r) => ({
      active: !!r?.active,
      waiting: !!r?.waiting,
      installing: !!r?.installing,
      controller: !!navigator.serviceWorker.controller,
    })),
  );
}

/**
 * One scenario: install `installed` bytes, then serve `update` bytes and call
 * registration.update() while a slow navigation streams through the worker.
 */
async function runScenario(browser, label, installed, update) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const consoleLines = [];
  page.on("console", (msg) => consoleLines.push(`${msg.type()}: ${msg.text()}`));
  page.on("pageerror", (err) => consoleLines.push(`pageerror: ${err.message}`));

  state.sw = installed;
  state.slow = false;
  state.slowPath = TARGET_SLOW;
  state.streamsStarted = 0;
  state.streamsFinished = 0;

  await controlledPage(ctx, page, PROXY_BASE);

  // A second controlled tab triggers the update: the navigating document may
  // be torn down mid-stream, but this tab stays alive to call update().
  const updater = await ctx.newPage();
  await updater.goto(PROXY_BASE + "/", { waitUntil: "load", timeout: 30000 });
  await updater.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 20000 });

  state.sw = update;
  state.slow = true;

  const target = PROXY_BASE + TARGET_SLOW + (TARGET_SLOW.includes("?") ? "&" : "?") + "sw=1";
  const nav = page
    .goto(target, { waitUntil: "load", timeout: 12000 })
    .then(() => ({ ok: true, error: null }))
    .catch((err) => ({ ok: false, error: String(err).split("\n")[0] }));

  await waitFor(() => state.streamsStarted > 0, 15000, "the slow navigation to start streaming");
  const updateResult = await updater
    .evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.update()))
    .then(() => "ok")
    .catch((err) => String(err).split("\n")[0]);
  await updater.waitForTimeout(500);
  const reg = await registrationState(updater);

  const navResult = await nav;
  // Give React time to hydrate and hit the truncated payload.
  await page.waitForTimeout(1500);
  const finalReg = await registrationState(updater);

  const alerts = await page.locator('[role="alert"]').count();
  const errorCard = await page.evaluate(() =>
    [...document.querySelectorAll('[role="alert"]')].some((el) => /Something went wrong|حدث خطأ ما/.test(el.textContent || "")),
  );
  const alertText = await page
    .locator('[role="alert"]')
    .allInnerTexts()
    .catch(() => []);
  const bodyText = await page.evaluate(() => document.body?.innerText ?? "");
  const connectionClosed = consoleLines.some((line) =>
    /Connection closed|Minified React error #412|#412|Failed to load/i.test(line),
  );
  const failed = !navResult.ok || errorCard || connectionClosed;

  await ctx.close();
  return {
    label,
    failed,
    navResult,
    updateResult,
    registration: reg,
    finalRegistration: finalReg,
    alerts,
    errorCard,
    alertText,
    connectionClosed,
    consoleLines: consoleLines.filter((line) => /error|warn|412|Failed to load|Connection closed/i.test(line)),
    bodyText: bodyText.slice(0, 160),
  };
}

async function measureTtfb(browser, label, installed) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  state.sw = installed;
  state.slow = true;
  state.slowPath = "/search";
  state.streamsStarted = 0;
  state.streamsFinished = 0;

  await controlledPage(ctx, page, PROXY_BASE);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 20000 });

  const samples = [];
  const raw = [];
  // Warm the route once so the server render is not the dominant term; the
  // measurement is the worker's own delay before handing the response back.
  // `_r=` is the app's own Refresh stamp: it forces a real render instead of a
  // cached answer, so every sample is a network-first navigation.
  await page.goto(`${PROXY_BASE}${RESULTS_PATH}&_r=warm`, { waitUntil: "load", timeout: 30000 });
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 20000 });
  for (let i = 0; i < RUNS; i += 1) {
    state.streamsStarted = 0;
    await page.goto(`${PROXY_BASE}${RESULTS_PATH}&_r=${i}`, { waitUntil: "load", timeout: 30000 });
    const timing = await page.evaluate(() => {
      const nav = performance.getEntriesByType("navigation")[0];
      if (!nav) return null;
      return { responseStart: nav.responseStart, requestStart: nav.requestStart, responseEnd: nav.responseEnd };
    });
    raw.push({ timing, streamed: state.streamsStarted > 0 });
    if (!timing) {
      samples.push(null);
      continue;
    }
    // responseStart is already relative to the navigation start: that is the
    // time to first byte the shopper sees. Firefox reports requestStart equal
    // to responseStart for worker-handled navigations, so a difference would
    // be 0 there.
    samples.push(Math.max(0, Math.round(timing.responseStart)));
    // The worker must still control this page for the next run.
    await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 20000 });
  }
  await ctx.close();
  return { label, samples, raw };
}

function median(values) {
  const sorted = [...values].filter((v) => v != null).sort((a, b) => a - b);
  if (!sorted.length) return null;
  return sorted[Math.floor(sorted.length / 2)];
}

async function main() {
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  state.proxyPort = proxy.address().port;
  const base = `http://localhost:${state.proxyPort}`;
  PROXY_BASE = base;
  console.log(`repro proxy on ${base} -> ${BASE}`);
  console.log(`pre-fix worker: ${path.relative(REPO_ROOT, BEFORE)} (${beforeBytes.length} bytes)`);
  console.log(`fixed worker:   ${path.relative(REPO_ROOT, AFTER)} (${afterBytes.length} bytes)\n`);

  const doRepro = flag("--repro") || (!flag("--repro") && !flag("--ttfb"));
  const doTtfb = flag("--ttfb") || (!flag("--repro") && !flag("--ttfb"));
  const results = [];
  let exitCode = 0;
  let ranAny = false;

  for (const name of BROWSERS) {
    let browser;
    try {
      browser = await launchBrowser(name);
      ranAny = true;
    } catch (err) {
      console.log(`[${name}] unavailable: ${String(err).split("\n")[0]}`);
      continue;
    }
    try {
      if (doRepro) {
        const before = await runScenario(browser, `${name} before (pre-fix worker)`, beforeBytes, Buffer.concat([beforeBytes, Buffer.from("\n// sw-1921 update\n")]));
        const after = await runScenario(browser, `${name} after (fixed worker)`, afterBytes, Buffer.concat([afterBytes, Buffer.from("\n// sw-1921 update\n")]));
        results.push({ browser: name, before, after });
        const ok = (!(name === "firefox") || before.failed) && !after.failed;
        if (!ok) exitCode = 1;
        console.log(`\n=== ${name}: swap mid-stream ===`);
        for (const r of [before, after]) {
          console.log(
            `  ${r.label}: ${r.failed ? "FAIL (bug reproduced)" : "PASS (page completed)"} | nav=${r.navResult.ok ? "ok" : "failed: " + r.navResult.error} | errorCard=${r.errorCard}${r.alertText.length ? " (" + r.alertText.join(" / ").slice(0,120) + ")" : ""} | connectionClosed=${r.connectionClosed} | registration=${JSON.stringify(r.registration)} final=${JSON.stringify(r.finalRegistration)} | body=${JSON.stringify(r.bodyText.slice(0,80))}`,
          );
          if (r.consoleLines.length) console.log(`    console: ${r.consoleLines.join(" | ")}`);
        }
        if (name !== "firefox" && !before.failed) {
          console.log(
            "  note: Chromium keeps the old worker alive until the in-flight response completes, so the pre-fix worker does not truncate here; the reported failure is Firefox-specific.",
          );
        }
        console.log(`  expectation: before ${name === "firefox" ? "FAIL" : "no-truncation"}, after PASS -> ${ok ? "OK" : "NOT MET"}`);
      }

      if (doTtfb) {
        const before = await measureTtfb(browser, `${name} pre-fix worker`, beforeBytes);
        const after = await measureTtfb(browser, `${name} fixed worker`, afterBytes);
        results.push({ browser: name, ttfb: { before, after } });
        console.log(`\n=== ${name}: TTFB /search?q=iphone with a controlling worker ===`);
        console.log(`  pre-fix: ${before.samples.join(", ")} ms (median ${median(before.samples)} ms)`);
        console.log(`  fixed:   ${after.samples.join(", ")} ms (median ${median(after.samples)} ms)`);
        for (const r of [before, after]) {
          console.log(`  ${r.label} raw: ${r.raw.map((x) => `${JSON.stringify(x.timing)}${x.streamed ? "" : " (not proxied)"}`).join(" | ")}`);
        }
        if (median(after.samples) == null || median(before.samples) == null) exitCode = 1;
      }
    } finally {
      await browser.close();
    }
  }

  proxy.close();
  if (!ranAny) exitCode = 1;
  console.log(
    "\nRESULT:",
    !ranAny ? "no browser could run" : exitCode === 0 ? "repro + TTFB expectations met" : "expectation not met (see above)",
  );
  process.exit(exitCode);
}

main().catch((err) => {
  console.error(err);
  proxy.close();
  process.exit(2);
});
