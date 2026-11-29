#!/usr/bin/env node
/**
 * REEA-1353 — cold-load no-paint diagnostic.
 *
 * QA's REEA-1346 pass recorded 1 of 20 cold `/results?q=iphone 17 pro` loads
 * (load #15) painting no `article.result-card` inside the 20 s poll even though
 * the navigation succeeded (responseStart 664 ms, FCP 772 ms). The REEA-1275
 * probe records a null and moves on; it does not say WHY. This probe keeps the
 * exact same load semantics (fresh browser context per load, one-shot
 * `rc_refresh=1`, 375x812, en-US chrome + en-KW accept-language, 50 ms poll,
 * 20 s card timeout) and adds the evidence a null load needs:
 *
 *  - console messages, page errors and failed requests for that load;
 *  - the DOM state at timeout: card count, first-card box, document size;
 *  - whether the SERVED document carried `article.result-card` server-side —
 *    the actual main-document response body the browser received, plus an
 *    independent cold fetch of the same URL for comparison;
 *  - the first-card arrival time and the stage-paint timeline (MutationObserver
 *    on card-count changes), so a null can be attributed to a serve-side stall
 *    (no card in the document) vs a paint/hydration path (card in the document
 *    but never boxed).
 *
 * Usage:
 *   BASE_URL=https://ns539626.ip-144-217-72.net SAMPLES=20 \
 *     node scripts/reea1353-probe.mjs "iphone 17 pro"
 *
 * Prints one JSON object; exit 0 always (this is a measurement tool, not a
 * gate). A `nulls > 0` line means at least one cold load painted no card.
 */
import { chromium } from "playwright-core";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";

const positional = process.argv.slice(2);
const baseFromArg = positional[0]?.startsWith("http") ? positional[0] : null;
const BASE = (process.env.BASE_URL?.trim() ?? baseFromArg ?? "https://ns539626.ip-144-217-72.net").replace(/\/$/, "");
const queries = baseFromArg ? positional.slice(1) : positional;
const QUERIES = queries.length > 0 ? queries : ["iphone 17 pro"];
const SAMPLES = Math.max(1, Number(process.env.SAMPLES ?? 20));
const CHROME = process.env.CHROME_PATH ?? "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
const POLL_MS = 50;
const CARD_TIMEOUT_MS = 20_000;
const SHOT_DIR = process.env.SHOT_DIR ?? "/tmp/reea1353-shots";

async function stamp() {
  const [commit, health] = await Promise.all([
    fetch(`${BASE}/__commit.txt`).then((r) => r.text()).then((t) => t.trim()).catch(() => null),
    fetch(`${BASE}/api/health`).then((r) => r.json()).catch(() => null),
  ]);
  return { commit, health };
}

const INIT_SCRIPT = () => {
  window.__firstCardFrameAt = null;
  window.__cardTimeline = [];
  const check = () => {
    if (window.__firstCardFrameAt !== null) return;
    for (const card of document.querySelectorAll("article.result-card")) {
      const r = card.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        window.__firstCardFrameAt = performance.now();
        return;
      }
    }
    requestAnimationFrame(check);
  };
  requestAnimationFrame(check);
  const note = () => {
    window.__cardTimeline.push({
      at: Math.round(performance.now()),
      cards: document.querySelectorAll("article.result-card").length,
      boxed: Array.from(document.querySelectorAll("article.result-card")).filter((c) => {
        const r = c.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      }).length,
      ready: document.readyState,
    });
  };
  const mo = new MutationObserver(note);
  mo.observe(document, { childList: true, subtree: true });
  note();
};

async function pollCard(page, started) {
  let firstCardMs = null;
  while (Date.now() - started < CARD_TIMEOUT_MS) {
    firstCardMs = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll("article.result-card"));
      for (const card of cards) {
        const r = card.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) return performance.now();
      }
      return null;
    });
    if (firstCardMs !== null) break;
    await page.waitForTimeout(POLL_MS);
  }
  return firstCardMs === null ? null : Math.round(firstCardMs);
}

async function readNav(page) {
  return page.evaluate(() => {
    const n = performance.getEntriesByType("navigation")[0];
    const fcp = performance.getEntriesByName("first-contentful-paint")[0];
    return {
      responseStart: n ? Math.round(n.responseStart) : null,
      domContentLoadedEventEnd: n ? Math.round(n.domContentLoadedEventEnd) : null,
      loadEventEnd: n ? Math.round(n.loadEventEnd) : null,
      duration: n ? Math.round(n.duration) : null,
      fcp: fcp ? Math.round(fcp.startTime) : null,
      firstCardFrameAt:
        window.__firstCardFrameAt === null ? null : Math.round(window.__firstCardFrameAt),
      cardTimeline: (window.__cardTimeline ?? []).slice(-12),
    };
  });
}

function urlFor(query) {
  return `${BASE}/results?q=${encodeURIComponent(query)}&_r=${Date.now()}-${randomUUID().slice(0, 8)}`;
}

/** Independent cold fetch of the same URL: does the served document carry cards? */
async function servedDocumentCheck(url) {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      headers: {
        "accept-language": "en-KW,en;q=0.9",
        "user-agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
        cookie: "rc_refresh=1",
      },
      redirect: "follow",
    });
    const body = await res.text();
    const cards = (body.match(/<article[^>]*class="[^"]*result-card/g) ?? []).length;
    const anyArticle = (body.match(/<article/g) ?? []).length;
    return {
      status: res.status,
      bytes: body.length,
      cardArticles: cards,
      anyArticles: anyArticle,
      elapsedMs: Date.now() - started,
      hasSkeleton: /skeleton-block/.test(body),
      hasPendingRow: /pending-row/.test(body),
    };
  } catch (err) {
    return { error: String(err?.message ?? err).split("\n")[0], elapsedMs: Date.now() - started };
  }
}

async function loadFresh(browser, query, index) {
  const context = await browser.newContext({
    viewport: { width: 375, height: 812 },
    locale: "en-US",
    extraHTTPHeaders: { "accept-language": "en-KW,en;q=0.9" },
  });
  await context.addCookies([{ name: "rc_refresh", value: "1", url: BASE }]);
  const page = await context.newPage();
  const consoleMsgs = [];
  const pageErrors = [];
  const failedRequests = [];
  const badResponses = [];
  const followUp = [];
  let docResponse = null;
  const navStarted = Date.now();
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") {
      consoleMsgs.push({ type: m.type(), text: m.text().slice(0, 400) });
    }
  });
  page.on("pageerror", (e) => pageErrors.push(String(e?.message ?? e).split("\n")[0].slice(0, 400)));
  page.on("requestfailed", (r) => {
    const f = r.failure();
    failedRequests.push({ url: r.url().slice(0, 300), error: f ? `${f.errorText}${f.canceled ? " (canceled)" : ""}` : "unknown" });
  });
  page.on("response", (r) => {
    const req = r.request();
    if (req.resourceType() === "document" && req.frame() === page.mainFrame()) docResponse = r;
    if (r.status() >= 400) badResponses.push({ url: r.url().slice(0, 300), status: r.status() });
    if (req.url().includes("/api/results-followup")) {
      followUp.push({ status: r.status(), atMs: Date.now() - navStarted, url: req.url().slice(0, 200) });
    }
  });
  await page.addInitScript(INIT_SCRIPT);
  const url = urlFor(query);
  const started = Date.now();
  try {
    await page.goto(url, { waitUntil: "commit", timeout: 30_000 });
    const firstCardMs = await pollCard(page, started);
    const nav = await readNav(page);
    const nullLoad = firstCardMs === null;
    let domState = null;
    let document = null;
    let servedDoc = null;
    if (nullLoad) {
      domState = await page.evaluate(() => {
        const cards = Array.from(document.querySelectorAll("article.result-card"));
        const first = cards[0];
        const r = first ? first.getBoundingClientRect() : null;
        const cs = first ? getComputedStyle(first) : null;
        return {
          cards: cards.length,
          firstBox: r ? { w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top) } : null,
          firstDisplay: cs ? cs.display : null,
          firstVisibility: cs ? cs.visibility : null,
          firstOpacity: cs ? cs.opacity : null,
          docBytes: document.documentElement.outerHTML.length,
          bodyTextHead: (document.body?.innerText ?? "").slice(0, 300),
          scripts: document.querySelectorAll("script").length,
          stylesheets: document.querySelectorAll('link[rel="stylesheet"]').length,
          inlineStyles: document.querySelectorAll("style").length,
        };
      });
    }
    // Always capture what the SERVED document carried: this is the line between
    // "serve-side stall / finalize-at-budget empty" and "paint/hydration path".
    if (docResponse) {
      try {
        const body = await Promise.race([
          docResponse.text(),
          new Promise((resolve) => setTimeout(() => resolve(null), 8_000)),
        ]);
        if (typeof body === "string") {
          document = {
            status: docResponse.status(),
            bytes: body.length,
            cardArticles: (body.match(/<article[^>]*class="[^"]*result-card/g) ?? []).length,
            anyArticles: (body.match(/<article/g) ?? []).length,
            hasSkeleton: /skeleton-block/.test(body),
            hasPendingRow: /pending-row/.test(body),
            hasCollectionCap: /collection cap/.test(body),
          };
        } else {
          document = { status: docResponse.status(), timedOut: true };
        }
      } catch (err) {
        document = { status: docResponse.status(), error: String(err?.message ?? err).split("\n")[0] };
      }
    }
    if (nullLoad) {
      servedDoc = await servedDocumentCheck(url);
      try {
        mkdirSync(SHOT_DIR, { recursive: true });
        await page.screenshot({ path: `${SHOT_DIR}/null-${index + 1}.png`, fullPage: false });
      } catch {}
    }
    return {
      index: index + 1,
      firstCardMs,
      nullLoad,
      nav,
      consoleMsgs,
      pageErrors,
      failedRequests,
      badResponses,
      followUp,
      domState,
      document,
      servedDoc,
    };
  } catch (err) {
    return {
      index: index + 1,
      firstCardMs: null,
      nullLoad: true,
      nav: null,
      navigationError: String(err?.message ?? err).split("\n")[0],
      consoleMsgs,
      pageErrors,
      failedRequests,
      badResponses,
      servedDoc: await servedDocumentCheck(url),
    };
  } finally {
    await context.close();
  }
}

const before = await stamp();
console.log(`BASE ${BASE}`);
console.log(`STAMP before ${before.commit}`);

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const report = {};
for (const query of QUERIES) {
  const samples = [];
  for (let i = 0; i < SAMPLES; i++) {
    const s = await loadFresh(browser, query, i);
    samples.push(s);
    const tag = s.nullLoad ? "NO-PAINT" : "paint";
    console.log(
      `  ${query} #${i + 1} ${tag} firstCard=${s.firstCardMs} ` +
        `responseStart=${s.nav?.responseStart ?? "?"} fcp=${s.nav?.fcp ?? "?"} ` +
        `docCards=${s.document?.cardArticles ?? "-"} servedCards=${s.servedDoc?.cardArticles ?? "-"}` +
        (s.nullLoad ? ` console=${s.consoleMsgs.length} pageErrors=${s.pageErrors.length} failedReq=${s.failedRequests.length}` : ""),
    );
  }
  const paints = samples.map((s) => s.firstCardMs).filter((v) => typeof v === "number").sort((a, b) => a - b);
  const nulls = samples.filter((s) => s.nullLoad);
  report[query] = {
    samples: SAMPLES,
    nulls: nulls.length,
    sortedPaints: paints,
    loads: samples,
  };
  const zeroDoc = samples.filter((s) => s.document && s.document.cardArticles === 0).length;
  const docUnknown = samples.filter((s) => !s.document || s.document.cardArticles === undefined).length;
  console.log(
    `SUMMARY ${query}: loads=${SAMPLES} noPaint=${nulls.length} servedDocZeroCards=${zeroDoc} servedDocUnknown=${docUnknown} p50=${paints[Math.floor(paints.length * 0.5)] ?? null} p75=${paints[Math.ceil(paints.length * 0.75) - 1] ?? null}`,
  );
}
await browser.close();
const after = await stamp();
console.log(`STAMP after ${after.commit} health=${JSON.stringify(after.health)}`);
const out = { stamp: { before, after }, samples: SAMPLES, report };
const outPath = process.env.PROBE_OUT ?? "/tmp/reea1353-probe.json";
writeFileSync(outPath, JSON.stringify(out, null, 2));
console.log(`WROTE ${outPath}`);
console.log(JSON.stringify({ stamp: out.stamp, report: Object.fromEntries(Object.entries(report).map(([q, r]) => [q, { samples: r.samples, nulls: r.nulls, sortedPaints: r.sortedPaints }])) }, null, 2));
