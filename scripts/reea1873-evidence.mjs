// REEA-1873 production evidence: department store rule, store chips, chips vs
// the page they open, department facets, the predicted department and the
// complete-load p75 of the three hot routes. Read-only against the live box.
const BASE = (process.env.BASE || "https://ns539626.ip-144-217-72.net").replace(/\/$/, "");

async function get(path) {
  const res = await fetch(BASE + path, { headers: { "user-agent": "Reemco-FullstackCoder/1.0" } });
  return { status: res.status, html: await res.text() };
}

const decode = (s) => s.replace(/&amp;/g, "&").replace(/&#x27;/g, "'").replace(/&quot;/g, '"');
const textOf = (s) => decode(s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());

function storeChips(html) {
  const out = [];
  const re = /href="\/results\?dept=([a-z-]+)&amp;store=([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  let m;
  while ((m = re.exec(html))) {
    const spans = [...m[3].matchAll(/<span[^>]*>([\s\S]*?)<\/span>/g)].map((s) => textOf(s[1]));
    out.push({ dept: m[1], slug: decode(m[2]), name: spans[0], count: spans[1] });
  }
  return out;
}

function deptChips(html) {
  const out = [];
  const re = /href="\/results\?q=[^"]*dept=([a-z-]+)[^"]*"[^>]*>([\s\S]*?)<\/a>/g;
  let m;
  while ((m = re.exec(html))) {
    const t = textOf(m[2]);
    const num = t.match(/([\d,]+)\s*$/);
    out.push({ slug: m[1], label: t.replace(/[\d,]+$/, "").trim(), count: num ? Number(num[1].replace(/,/g, "")) : null });
  }
  return out;
}

function countLine(html) {
  const p = html.match(/([\d,]+)\s*products/);
  const s = html.match(/([\d,]+)\s*Kuwait stores/);
  return { products: p ? Number(p[1].replace(/,/g, "")) : null, stores: s ? Number(s[1].replace(/,/g, "")) : null };
}

function headerLine(html) {
  const p = html.match(/([\d,]+)\s*products/);
  const s = html.match(/([\d,]+)\s*stores/);
  return { products: p ? Number(p[1].replace(/,/g, "")) : null, stores: s ? Number(s[1].replace(/,/g, "")) : null };
}

const DEPTS = ["electronics", "home-furniture", "fashion", "beauty-care", "groceries", "pharmacy-health", "toys"];
const results = { served: null, depts: {}, storeChips: {}, chips: {}, prediction: null, facets: {}, timings: {}, errors: [] };

results.served = (await get("/__commit.txt")).html.trim();

for (const dept of DEPTS) {
  const page = await get(`/d/${dept}`);
  const stores = storeChips(page.html);
  results.depts[dept] = { status: page.status, header: headerLine(page.html), listed: stores.length, stores: stores.slice(0, 10) };
  for (const chip of stores.slice(0, 3)) {
    const opened = await get(`/results?dept=${dept}&store=${encodeURIComponent(chip.slug)}`);
    const line = countLine(opened.html);
    results.storeChips[`${dept}/${chip.slug}`] = {
      chip: chip.count, page: line.products, match: String(chip.count) === String(line.products), status: opened.status,
    };
  }
}

for (const q of ["milk", "coffee", "perfume", "rice"]) {
  const page = await get(`/results?q=${encodeURIComponent(q)}`);
  const chips = deptChips(page.html);
  const line = countLine(page.html);
  const rows = [];
  for (const chip of chips) {
    const opened = await get(`/results?q=${encodeURIComponent(q)}&dept=${chip.slug}`);
    const scoped = countLine(opened.html);
    rows.push({ dept: chip.slug, chip: chip.count, page: scoped.products, match: String(chip.count) === String(scoped.products) });
  }
  results.chips[q] = { page: line.products, chips: rows };
}

const ac = await get(`/results?q=${encodeURIComponent("air conditioner")}`);
results.prediction = { firstChip: deptChips(ac.html)[0] || null, page: countLine(ac.html).products };

const facetCases = [
  ["electronics", "tv", "screen"],
  ["groceries", "rice", "size"],
  ["fashion", "dress", "gender"],
  ["home-furniture", "sofa", "color"],
  ["beauty-care", "perfume", "brand"],
  ["pharmacy-health", "diaper", "size"],
];
for (const [dept, q, facet] of facetCases) {
  const before = await get(`/results?q=${encodeURIComponent(q)}&dept=${dept}`);
  const beforeLine = countLine(before.html);
  const re = new RegExp(`href="([^"]*\\?[^"]*${facet}=[^"]*)"`, "g");
  const links = [...new Set([...before.html.matchAll(re)].map((m) => decode(m[1])))];
  const link = links.find((l) => l.includes(`dept=${dept}`)) || links[0];
  if (!link) {
    results.facets[`${dept}/${q}/${facet}`] = { before: beforeLine.products, facetLink: null };
    continue;
  }
  const after = await get(link.replace(BASE, ""));
  results.facets[`${dept}/${q}/${facet}`] = {
    before: beforeLine.products,
    facetLink: link,
    after: countLine(after.html).products,
    changed: countLine(after.html).products !== beforeLine.products,
  };
}

for (const path of ["/", "/results?q=milk", "/d/groceries"]) {
  const times = [];
  for (let i = 0; i < 5; i += 1) {
    const t0 = Date.now();
    const res = await fetch(BASE + path, { headers: { "user-agent": "Reemco-FullstackCoder/1.0" } });
    await res.text();
    times.push(Number(((Date.now() - t0) / 1000).toFixed(3)));
  }
  times.sort((a, b) => a - b);
  results.timings[path] = { times, p75: times[3] };
}

console.log(JSON.stringify(results, null, 2));
