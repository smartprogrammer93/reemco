/**
 * REEA-1370 — focused computed --rc-* token probe on the served document.
 * Loads one live results page in Chromium and reads the resolved design tokens
 * from the served stylesheet (the token layer the Designer measured absent on
 * earlier stamps). One page load, so it fits the production collection budget.
 *
 * Usage: node scratch/reea1370-token-probe.mjs [baseUrl]
 */
import { chromium } from "playwright-core";

const BASE = (process.argv[2] ?? "https://ns539626.ip-144-217-72.net").replace(/\/$/, "");
const CHROME = process.env.CHROME_PATH ?? "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
const TOKENS = [
  "--rc-bg",
  "--rc-focus",
  "--rc-warn-ink",
  "--rc-elev-1",
  "--rc-radius-card",
  "--rc-radius-row",
  "--rc-radius-chip",
  "--rc-radius-panel",
  "--rc-radius-control",
  "--rc-radius-button",
  "--rc-radius-pill",
  "--rc-radius-image",
  "--rc-status-radius",
  "--rc-canvas",
  "--rc-brand",
  "--rc-accent",
  "--rc-body-text",
];

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  const resp = await page.goto(`${BASE}/results?q=iphone%2017%20pro`, {
    waitUntil: "domcontentloaded",
    timeout: 120000,
  });
  const data = await page.evaluate((tokens) => {
    const root = getComputedStyle(document.documentElement);
    const resolved = {};
    for (const name of tokens) resolved[name] = root.getPropertyValue(name).trim();
    const bodyBg = getComputedStyle(document.body).backgroundColor;
    const styleTags = [...document.querySelectorAll("style")];
    const sheets = [...document.querySelectorAll('link[rel="stylesheet"]')].map((l) =>
      l.getAttribute("href"),
    );
    return {
      title: document.title,
      lang: document.documentElement.getAttribute("lang"),
      dir: document.documentElement.getAttribute("dir"),
      bodyBackground: bodyBg,
      tokens: resolved,
      styleTags: styleTags.length,
      stylesheetLinks: sheets,
      htmlBytes: document.documentElement.outerHTML.length,
      cards: document.querySelectorAll(".rc-card, [data-testid='result-card']").length,
    };
  }, TOKENS);
  console.log(
    JSON.stringify(
      {
        base: BASE,
        status: resp?.status() ?? null,
        finalUrl: page.url(),
        ...data,
        tokensResolved: TOKENS.filter((t) => data.tokens[t] !== "").length,
        tokensRequested: TOKENS.length,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}
