// REEA-1873 fix-round verification: filtered All chips, malformed /c/, and the
// store+query count line. Read-only against the live box.
const BASE = (process.env.BASE || "https://ns539626.ip-144-217-72.net").replace(/\/$/, "");
const get = async (p) => {
  const res = await fetch(BASE + p, { headers: { "user-agent": "Reemco-FullstackCoder/1.0" } });
  return { status: res.status, html: await res.text() };
};
const textOf = (s) => s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const countLine = (html) => {
  const p = html.match(/([\d,]+)\s*products/);
  const s = html.match(/([\d,]+)\s*Kuwait stores/);
  return { products: p ? Number(p[1].replace(/,/g, "")) : null, stores: s ? Number(s[1].replace(/,/g, "")) : null };
};

const out = { served: (await get("/__commit.txt")).html.trim() };

// 1. Filtered All search: the chips must link without the filter and count the
// page they open.
for (const q of ["samsung", "iphone 17 pro"]) {
  const page = await get(`/results?q=${encodeURIComponent(q)}&storage=256+GB`);
  const chips = [...page.html.matchAll(/href="(\/results\?[^"]*dept=[a-z-]+[^"]*)"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => ({
    href: m[1].replace(/&amp;/g, "&"),
    text: textOf(m[2]),
  }));
  const rows = [];
  for (const chip of chips.slice(0, 3)) {
    const num = chip.text.match(/([\d,]+)\s*$/);
    const opened = await get(chip.href);
    rows.push({
      href: chip.href,
      carriesFilter: chip.href.includes("storage="),
      chip: num ? Number(num[1].replace(/,/g, "")) : null,
      page: countLine(opened.html).products,
    });
  }
  out.filtered = out.filtered || {};
  out.filtered[q] = rows;
}

// 2. Malformed category paths.
out.malformed = {};
for (const p of ["/c/%E0%A4", "/c/%E0%A4%A", "/c/%FF"]) {
  out.malformed[p] = (await get(p)).status;
}

// 3. Store+query count line: the search count, not the store catalogue.
const lulu = await get("/results?q=lulu+rice&dept=groceries");
out.storeQuery = {
  q: "lulu rice",
  countLine: countLine(lulu.html),
  cards: (lulu.html.match(/href="\/product\//g) || []).length,
  catalogueLine: lulu.html.match(/([\d,]+)\s*products/)?.[1],
};
const chipPage = await get("/results?dept=groceries&store=lulu");
out.storeChipPage = countLine(chipPage.html);

// 4. Regressions: milk chips still match, and the /d store chip still matches.
const milk = await get("/results?q=milk");
const milkChips = [...milk.html.matchAll(/href="(\/results\?[^"]*dept=[a-z-]+[^"]*)"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => ({
  href: m[1].replace(/&amp;/g, "&"),
  text: textOf(m[2]),
}));
out.milk = [];
for (const chip of milkChips.slice(0, 5)) {
  const num = chip.text.match(/([\d,]+)\s*$/);
  const opened = await get(chip.href);
  out.milk.push({ dept: chip.href.match(/dept=([a-z-]+)/)?.[1], chip: num ? Number(num[1].replace(/,/g, "")) : null, page: countLine(opened.html).products });
}
const groc = await get("/d/groceries");
const storeChips = [...groc.html.matchAll(/href="\/results\?dept=([a-z-]+)&amp;store=([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => ({
  slug: m[2], count: (textOf(m[3]).match(/([\d,]+)\s*$/) || [])[1],
}));
out.groceriesStoreChips = [];
for (const chip of storeChips.slice(0, 3)) {
  const opened = await get(`/results?dept=groceries&store=${chip.slug}`);
  out.groceriesStoreChips.push({ slug: chip.slug, chip: Number(chip.count.replace(/,/g, "")), page: countLine(opened.html).products });
}

console.log(JSON.stringify(out, null, 2));
