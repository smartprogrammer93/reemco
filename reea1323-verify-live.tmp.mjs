/**
 * REEA-1323 — served-head verification (AC1/AC2/AC4 evidence).
 *
 * Fetches the live home HTML in EN and AR and checks the category index:
 *  - AC1: no `.rc-cat-count` in the rendered markup OR the RSC flight payload,
 *    and no digit inside any category label
 *  - AC2: all eight `/c/<slug>` links (and `/ar/c/<slug>` in AR) with the
 *    direction arrow intact
 *  - AC4: prints the served `/__commit.txt` and `/api/health`
 *
 *   BASE=https://ns539626.ip-144-217-72.net node reea1323-verify-live.tmp.mjs
 */
const BASE = (process.env.BASE || "https://ns539626.ip-144-217-72.net").replace(/\/+$/, "");
const slugs = [
  "laptops",
  "headphones",
  "air-fryers",
  "phones",
  "washing-machines",
  "refrigerators",
  "tv",
  "pharmacy",
];
const stripTags = (s) => s.replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").trim();
const decode = (s) =>
  s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

const stamp = (await (await fetch(`${BASE}/__commit.txt`)).text()).trim();
const health = await (await fetch(`${BASE}/api/health`)).json();
console.log(`served stamp: ${stamp}`);
console.log(`health: ${JSON.stringify(health)}`);

let failed = 0;
const fail = (msg) => {
  failed += 1;
  console.log(`FAIL ${msg}`);
};

for (const locale of ["en", "ar"]) {
  const path = locale === "ar" ? "/ar" : "/";
  const res = await fetch(BASE + path, { headers: { "accept-language": locale === "ar" ? "ar-KW" : "en-KW" } });
  const html = await res.text();
  const prefix = locale === "ar" ? "/ar" : "";
  console.log(`\n${locale.toUpperCase()} ${path}: HTTP ${res.status}, ${html.length} bytes`);

  const anchors = [...html.matchAll(/<a class="rc-cat" href="([^"]+)">([\s\S]*?)<\/a>/g)];
  const hrefs = anchors.map((m) => m[1]);
  const texts = anchors.map((m) => decode(stripTags(m[2])));
  console.log(`  markup category anchors: ${anchors.length}`);
  console.log(`  hrefs: ${hrefs.join(" ")}`);
  console.log(`  labels: ${JSON.stringify(texts)}`);
  console.log(`  markup rc-cat-count: ${(html.match(/rc-cat-count/g) || []).length}`);
  console.log(`  markup rc-icon-dir: ${(html.match(/rc-icon-dir/g) || []).length}`);
  const flightCatCount = (html.match(/"className":"rc-cat-count"/g) || []).length;
  const flightCatLinks = (html.match(/"className":"rc-cat"/g) || []).length;
  console.log(`  flight rc-cat-count: ${flightCatCount}`);
  console.log(`  flight rc-cat entries: ${flightCatLinks}`);

  if (res.status !== 200) fail(`${locale} home HTTP ${res.status}`);
  if (anchors.length !== 8) fail(`${locale} category anchors ${anchors.length} != 8`);
  if (JSON.stringify(hrefs) !== JSON.stringify(slugs.map((s) => `${prefix}/c/${s}`)))
    fail(`${locale} hrefs do not match the eight /c/<slug> routes`);
  if ((html.match(/rc-cat-count/g) || []).length !== 0) fail(`${locale} markup still carries rc-cat-count`);
  if (flightCatCount !== 0) fail(`${locale} flight payload still carries rc-cat-count`);
  if ((html.match(/rc-icon-dir/g) || []).length < 8) fail(`${locale} arrows missing`);
  for (const [i, text] of texts.entries()) {
    if (/\d/.test(text)) fail(`${locale} label "${text}" carries a numeric token`);
    if (!text) fail(`${locale} label ${i} empty`);
  }
}

console.log(failed === 0 ? "\nPASS: all REEA-1323 checks green on the served head" : `\n${failed} CHECK(S) FAILED`);
process.exit(failed === 0 ? 0 : 1);
