/**
 * REEA-1396 — live beacon probe for the page_view / product_view / share
 * counter basis.
 *
 * Usage:
 *   BASE_URL=https://ns539626.ip-144-217-72.net node scripts/reea1396-beacon-probe.mjs
 *
 * It loads a real results page and a real product-detail page in a headless
 * browser with a SHOPPER User-Agent, captures every /api/events beacon the
 * client sends, and asserts:
 *   1. one results-page load fires exactly ONE `page_view` beacon;
 *   2. one product-detail load fires exactly ONE `product_view` beacon (and no
 *      `page_view` — the surfaces are separate counters);
 *   3. a share click on the product-detail page fires exactly ONE
 *      `share_whatsapp` beacon, backed by that page's counted view;
 *   4. a BOT User-Agent fires NO page_view / product_view (the transport bot
 *      gate) and therefore NO share_whatsapp either (the page-view latch).
 *
 * Then it reads /api/metrics/weekly and prints the published CTR basis label
 * so the served stamp, the numerator/denominator names and the floor can be
 * quoted in the ticket. Exit code 1 means a check failed; the JSON on stdout
 * is the evidence.
 */
import { chromium as pw } from "playwright-core";
import chromium from "@sparticuz/chromium";

const BASE = (process.env.BASE_URL || "https://ns539626.ip-144-217-72.net").replace(/\/$/, "");
const SHOPPER_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const BOT_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36";

process.env.HOME = process.env.HOME || "/tmp";

async function capture(page) {
  await page.addInitScript(() => {
    window.__beacons = [];
    const orig = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = (url, data) => {
      try {
        if (data && typeof data.text === "function") {
          data.text().then((t) => window.__beacons.push({ body: t }));
        } else {
          window.__beacons.push({ body: String(data) });
        }
      } catch {
        /* capture must never break the page */
      }
      return orig(url, data);
    };
  });
}

async function types(page) {
  return page.evaluate(() =>
    window.__beacons.map((b) => {
      try {
        return JSON.parse(b.body).events.map((e) => e.type);
      } catch {
        return ["<unparsable>"];
      }
    }),
  );
}

async function shareOnPage(page) {
  await page.evaluate(() => {
    const t = document.querySelector("[data-share-trigger]");
    if (t) t.click();
  });
  await page.waitForTimeout(700);
  await page.evaluate(() => {
    const w = document.querySelector("[data-share-whatsapp]");
    if (w) w.click();
  });
  await page.waitForTimeout(1500);
}

async function run(ua, label) {
  const browser = await pw.launch({
    executablePath: await chromium.executablePath(),
    args: [...chromium.args, "--headless=new"],
    headless: true,
  });
  const out = { label, ua, results: {}, pdp: {} };
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, userAgent: ua });

    const results = await ctx.newPage();
    await capture(results);
    await results.goto(`${BASE}/results?q=iphone`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await results.waitForTimeout(12_000);
    out.results.onLoad = await types(results);

    const pdp = await ctx.newPage();
    await capture(pdp);
    await pdp.goto(`${BASE}/product/apple-iphone17-256gb`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await pdp.waitForTimeout(12_000);
    out.pdp.onLoad = await types(pdp);
    await shareOnPage(pdp);
    out.pdp.afterShare = await types(pdp);
  } finally {
    await browser.close();
  }
  return out;
}

function flatten(groups) {
  return groups.flatMap((g) => g);
}

function assert(cond, msg, failures) {
  if (!cond) failures.push(msg);
}

const failures = [];
const evidence = { base: BASE, checks: {} };

for (const [ua, label] of [
  [SHOPPER_UA, "shopper"],
  [BOT_UA, "bot"],
]) {
  const runOut = await run(ua, label);
  evidence.checks[label] = runOut;

  const resultsLoad = flatten(runOut.results.onLoad);
  const pdpLoad = flatten(runOut.pdp.onLoad);
  const pdpShare = flatten(runOut.pdp.afterShare);
  const pageViews = (xs) => xs.filter((t) => t === "page_view").length;
  const productViews = (xs) => xs.filter((t) => t === "product_view").length;
  const shares = (xs) => xs.filter((t) => t === "share_whatsapp").length;

  if (label === "shopper") {
    assert(pageViews(resultsLoad) === 1, "shopper results page must fire exactly one page_view", failures);
    assert(pageViews(pdpLoad) === 0, "product-detail page must not fire page_view", failures);
    assert(productViews(pdpLoad) === 1, "shopper product-detail page must fire exactly one product_view", failures);
    assert(shares(pdpShare) === 1, "a PDP share click must fire exactly one share_whatsapp", failures);
    assert(
      shares(pdpShare) <= productViews(pdpLoad),
      "a share click must be backed by a counted page view (share <= product_view)",
      failures,
    );
  } else {
    assert(pageViews(resultsLoad) === 0, "bot results page must fire no page_view", failures);
    assert(productViews(pdpLoad) === 0, "bot product-detail page must fire no product_view", failures);
    assert(shares(pdpShare) === 0, "bot share click must not be counted without a counted page view", failures);
  }
}

const weekly = await fetch(`${BASE}/api/metrics/weekly?weeks=4`).then((r) => r.json());
const stamp = await fetch(`${BASE}/__commit.txt`).then((r) => r.text());
evidence.served_stamp = stamp.trim();
evidence.weekly = {
  generated_at: weekly.generated_at,
  weeks: Object.fromEntries(
    Object.entries(weekly.weeks || {}).map(([week, w]) => [
      week,
      {
        shopper_serves: w.shopper_serves,
        shopper_pdp_views: w.shopper_pdp_views,
        ctr_denominator_shopper: w.ctr_denominator_shopper,
        offer_link_clicks: w.offer_link_clicks,
        offer_link_ctr_shopper: w.offer_link_ctr_shopper,
        share_whatsapp: w.share_whatsapp,
        offer_link_ctr_shopper_basis: w.offer_link_ctr_shopper_basis,
        offer_link_ctr_shopper_null_reason: w.offer_link_ctr_shopper_null_reason,
      },
    ]),
  ),
  ctr_basis_reconciliation: weekly.methodology && weekly.methodology.ctr_basis_reconciliation,
};
evidence.failures = failures;

console.log(JSON.stringify(evidence, null, 2));
if (failures.length > 0) {
  console.error(`FAILED: ${failures.length} check(s)`);
  process.exit(1);
}
