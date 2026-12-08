#!/usr/bin/env node
/**
 * REEA-1863 browser-tier soak.
 *
 * Runs the production headless module (not a probe copy) against three
 * bot-protected Kuwait stores for 30 minutes, aiming for 100 page loads, and
 * counts browser crashes. Run it inside the ingest container on the box:
 *
 *   docker cp scripts/reea1863-browser-soak.mjs reemco-ingest-1:/data/ingest/soak.mjs
 *   docker exec -u 1001 -e REEMCO_KW_EGRESS_PROXY=http://10.9.0.1:3128 \
 *     reemco-ingest-1 node /data/ingest/soak.mjs
 *
 * A load that fails for an edge reason is not a crash; only a closed/crashed
 * renderer counts, because that is the failure this ticket fixes.
 */
import { register } from "node:module";
register("./ts-path-loader.mjs", import.meta.url);

const { headlessHtml, headlessLastError, closeHeadless } = await import("@/lib/retailers/headless");
const { HEADLESS_POLITENESS } = await import("@/lib/retailers/politeness");

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = args.indexOf(name);
  if (index < 0) return fallback;
  const value = Number(args[index + 1]);
  return Number.isFinite(value) ? value : fallback;
};
const minutes = flag("--minutes", 30);
const targetLoads = flag("--loads", 100);
const windowMs = minutes * 60 * 1000;

/** Three stores, each with the page its ingester actually reads. */
const STORES = [
  {
    slug: "home-centre",
    politeness: HEADLESS_POLITENESS,
    urls: [
      "https://www.homecentre.com/kw/en/sitemap_categories.xml",
      "https://www.homecentre.com/kw/en/buy-alex-construction-trucks-cotton-printed-4piece-single-comforter-and-sheet-set-135x220-cm/p/164650658",
    ],
  },
  {
    slug: "next-store",
    politeness: HEADLESS_POLITENESS,
    urls: ["https://www.nextstore.com.kw/", "https://www.nextstore.com.kw/computers.html"],
  },
  {
    slug: "noon-kw",
    politeness: HEADLESS_POLITENESS,
    urls: ["https://www.noon.com/kuwait-en/electronics-and-mobiles/"],
  },
];

const started = Date.now();
let loads = 0;
let crashes = 0;
let failures = 0;
let empty = 0;
let lastLaunchError = "";
const perStore = Object.fromEntries(STORES.map((store) => [store.slug, { loads: 0, crashes: 0, bytes: 0 }]));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

console.log(
  JSON.stringify({
    ts: new Date().toISOString(),
    msg: "soak-start",
    minutes,
    targetLoads,
    stores: STORES.map((store) => store.slug),
    proxy: process.env.REEMCO_KW_EGRESS_PROXY ?? "unset",
  }),
);

while (loads < targetLoads && Date.now() - started < windowMs) {
  const store = STORES[loads % STORES.length];
  const url = store.urls[Math.floor(loads / STORES.length) % store.urls.length];
  const gap = Math.max(0, Math.min(16_800, (windowMs - (Date.now() - started)) / (targetLoads - loads)));
  await sleep(gap);
  const t0 = Date.now();
  try {
    const page = await headlessHtml(url, store.politeness, { store: store.slug, egress: "kw" });
    loads += 1;
    perStore[store.slug].loads += 1;
    perStore[store.slug].bytes += page.html.length;
    if (page.html.length < 4000) empty += 1;
    console.log(
      JSON.stringify({
        ts: new Date().toISOString(),
        msg: "load-ok",
        n: loads,
        store: store.slug,
        status: page.status,
        bytes: page.html.length,
        ms: Date.now() - t0,
        head: page.html.slice(0, 110).replace(/\s+/g, " "),
      }),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // A crashed renderer can surface as a navigation error (a tunnel failure is
    // reported first); the module's own last-launch error is the authority.
    const launchError = headlessLastError();
    const crashed =
      /closed|disconnected|crash|Target page/i.test(message) ||
      (/crash|closed|disconnected/i.test(launchError) && launchError !== lastLaunchError);
    lastLaunchError = launchError;
    if (crashed) crashes += 1;
    else failures += 1;
    if (crashed) perStore[store.slug].crashes += 1;
    console.log(
      JSON.stringify({
        ts: new Date().toISOString(),
        msg: crashed ? "load-crash" : "load-error",
        n: loads,
        store: store.slug,
        ms: Date.now() - t0,
        error: message,
        lastLaunchError: headlessLastError(),
      }),
    );
  }
}

await closeHeadless();
console.log(
  JSON.stringify({
    ts: new Date().toISOString(),
    msg: "soak-done",
    elapsedMinutes: Number(((Date.now() - started) / 60_000).toFixed(1)),
    loads,
    crashes,
    failures,
    empty,
    perStore,
  }),
);
