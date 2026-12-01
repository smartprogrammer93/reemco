#!/usr/bin/env node
/**
 * REEA-1348 — re-runnable live probe: the PDP share payload must name the
 * variant the page is showing and quote that variant's amount, before AND
 * after a shopper switches chips.
 *
 * Why a browser and not curl: `data-share-message` only exists after
 * hydration (the share dialog is portaled post-mount), and AC2 is about a
 * chip switch, which is client state. The SSR HTML can only show the default
 * selection.
 *
 * Usage (from the repo root; QA / Designer re-runnable):
 *   node scripts/reea1348-share-variant.mjs \
 *     --base https://ns539626.ip-144-217-72.net \
 *     --product sony-wh1000xm5 --locale en
 *   node scripts/reea1348-share-variant.mjs --locale ar
 *   node scripts/reea1348-share-variant.mjs --viewport 1280x800
 *
 * Options:
 *   --base <url>        default https://ns539626.ip-144-217-72.net
 *   --product <slug>    default sony-wh1000xm5 (the ticket's measured PDP)
 *   --locale en|ar      default en; ar also loads /ar/product/<slug> + ar-KW
 *   --viewport WxH      default 375x812
 *   --chromium <path>   default $CHROMIUM_PATH, else the office Playwright
 *                       bundle at /opt/ms-playwright/chromium-1194/...
 *   --timeout <ms>      per-page load budget, default 90000
 *
 * Exit code 0 = every checked variant passed; 1 = a mismatch (printed);
 * 2 = setup problem (no product / no variants / no browser).
 */
import { chromium } from "playwright-core";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const BASE = opt("base", "https://ns539626.ip-144-217-72.net").replace(/\/+$/, "");
const PRODUCT = opt("product", "sony-wh1000xm5");
const LOCALE = opt("locale", "en") === "ar" ? "ar" : "en";
const [VW, VH] = opt("viewport", "375x812").split("x").map((n) => Number(n));
const TIMEOUT = Number(opt("timeout", "90000"));
const CHROMIUM =
  opt("chromium", process.env.CHROMIUM_PATH) ||
  "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";

const URL = LOCALE === "ar" ? `${BASE}/ar/product/${PRODUCT}` : `${BASE}/product/${PRODUCT}`;
const LRI = "\u2066";
const PDI = "\u2069";
const stripIsolates = (s) => s.split(LRI).join("").split(PDI).join("");
const amountOf = (s) => (s.match(/(\d+\.\d{3})/) ?? [null])[0];
/** The chip's own name without the trailing price token ("BlueKD 90.800" →
 *  "Blue"; "64GB / BlackKD 90.800" → "64GB / Black"). */
const chipNameOf = (text) =>
  (text ?? "").replace(/\s*(KD|د\.ك)\s*[\d.,]+$/, "").trim();

const results = [];
let failures = 0;

function snapshot() {
  return {
    h1: document.querySelector("h1")?.textContent?.replace(/\s+/g, " ").trim() ?? "",
    productId: document.querySelector(".rc-product-wrap")?.getAttribute("data-product-id") ?? "",
    heroPrice: document.querySelector(".rc-product-price")?.textContent?.replace(/\s+/g, " ").trim() ?? "",
    shareMessage:
      document.querySelector("[data-share-whatsapp]")?.getAttribute("data-share-message") ?? "",
    chips: [...document.querySelectorAll(".rc-variant")].map((label) => ({
      label: label.textContent?.replace(/\s+/g, " ").trim() ?? "",
      selected: label.classList.contains("is-selected"),
      value: label.querySelector("input")?.value ?? "",
    })),
  };
}

function check(phase, snap) {
  const selected = snap.chips.find((c) => c.selected);
  const selectedName = chipNameOf(selected?.label);
  const message = stripIsolates(snap.shareMessage);
  const problems = [];
  if (!snap.h1) problems.push("no h1");
  if (!message) problems.push("no data-share-message (share surface not hydrated?)");
  if (!selected) problems.push("no selected variant chip");
  if (selected && snap.h1 && selectedName && !snap.h1.toLowerCase().includes(selectedName.toLowerCase())) {
    problems.push(`h1 does not name the selected chip "${selectedName}"`);
  }
  const titlePart = message.split(" — ")[0] ?? "";
  if (snap.h1 && titlePart && titlePart.toLowerCase() !== snap.h1.toLowerCase()) {
    problems.push(`share title "${titlePart}" != h1 "${snap.h1}"`);
  }
  const heroAmount = amountOf(snap.heroPrice);
  if (heroAmount) {
    const line1 = message.split("\n").find((l) => /^\d+\./.test(l.trim()));
    const shareAmount = line1 ? amountOf(line1) : null;
    if (!shareAmount) problems.push("share carries no retailer amount");
    else if (shareAmount !== heroAmount) {
      problems.push(`share quotes ${shareAmount} but the hero price is ${heroAmount}`);
    }
  }
  const pass = problems.length === 0;
  if (!pass) failures += 1;
  results.push({ phase, pass, problems, snap });
  console.log(
    JSON.stringify({
      phase,
      pass,
      problems,
      h1: snap.h1,
      selectedChip: selectedName ?? null,
      heroPrice: snap.heroPrice,
      shareMessage: message,
    }),
  );
}

async function settle(page) {
  await page.waitForSelector("h1", { timeout: TIMEOUT });
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".rc-variant").length > 0 &&
      document.querySelector("[data-share-whatsapp]") !== null &&
      document.querySelector(".rc-product-price") !== null,
    undefined,
    { timeout: TIMEOUT },
  );
  // The live collection can still land after hydration; wait for the share
  // payload to stop moving so the read is the settled render, not a transient.
  await page.waitForTimeout(2500);
}

async function main() {
  const browser = await chromium.launch({
    headless: true,
    executablePath: CHROMIUM,
    args: ["--no-sandbox"],
  });
  try {
    const context = await browser.newContext({
      viewport: { width: VW, height: VH },
      locale: LOCALE === "ar" ? "ar-KW" : "en-KW",
    });
    const page = await context.newPage();
    const t0 = Date.now();
    await page.goto(URL, { waitUntil: "commit", timeout: TIMEOUT });
    await settle(page);
    console.log(JSON.stringify({ url: page.url(), locale: LOCALE, viewport: `${VW}x${VH}`, loadedMs: Date.now() - t0 }));

    check("default-selection", await page.evaluate(snapshot));
    const values = await page.evaluate(() =>
      [...document.querySelectorAll(".rc-variant-input")].map((i) => i.value),
    );
    if (values.length === 0) {
      console.error("no variant chips on this PDP — pick a variant-bearing --product");
      process.exitCode = 2;
      return;
    }
    for (const value of values) {
      await page.locator(`input.rc-variant-input[value="${value}"]`).check({ force: true });
      await page.waitForTimeout(1200);
      check(`selected:${value}`, await page.evaluate(snapshot));
    }
  } finally {
    await browser.close();
  }
  console.log(JSON.stringify({ checked: results.length, failures }));
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((err) => {
  console.error("probe error:", err?.message ?? err);
  process.exitCode = 2;
});
