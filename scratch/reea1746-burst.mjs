// REEA-1746 — 20-concurrent GPTBot cold burst probe.
// Usage: node scratch/reea1746-burst.mjs [BASE] [queriesFile]
// Prints per-query wall clock (ttfb + total), card/grid resolution, and the
// static-probe distribution measured concurrently.
const BASE = process.argv[2] || process.env.BASE || "https://ns539626.ip-144-217-72.net";
const UA =
  "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)";
const QUERIES_FROM_ENV = (process.env.QUERIES ?? "").split("|").map((q) => q.trim()).filter(Boolean);
const QUERIES = QUERIES_FROM_ENV.length > 0 ? QUERIES_FROM_ENV : [
  "anker power bank",
  "keychron k2 keyboard",
  "sony wh-1000xm4",
  "logitech mx master 3s",
  "samsung galaxy watch 7",
  "xiaomi redmi note 13",
  "dyson v15 detect",
  "philips hue starter kit",
  "razer blackwidow v4",
  "asus rog strix g16",
  "bose quietcomfort ultra",
  "garmin fenix 7",
  "instant pot duo 7",
  "tefal air fryer",
  "nintendo switch oled",
  "corsair k70 rgb",
  "sony a7 iv camera",
  "lenovo legion 5",
  "google pixel 9 pro",
  "amazon echo dot 5",
];
const PROBE_PATH = process.env.PROBE || "/__commit.txt";
const probe = [];
let probing = true;
const probeLoop = (async () => {
  while (probing) {
    const t0 = performance.now();
    try {
      const r = await fetch(BASE + PROBE_PATH, { cache: "no-store" });
      await r.text();
    } catch {}
    probe.push(performance.now() - t0);
    await new Promise((res) => setTimeout(res, 50));
  }
})();
const t0 = performance.now();
const results = await Promise.all(
  QUERIES.map(async (q) => {
    const s = performance.now();
    let res,
      body = "",
      ttfb = null;
    try {
      res = await fetch(`${BASE}/results?q=${encodeURIComponent(q)}`, {
        headers: { "user-agent": UA },
        cache: "no-store",
      });
      ttfb = performance.now() - s;
      body = await res.text();
    } catch {
      return { q, status: 0, ms: performance.now() - s, ttfb, cards: 0, unresolved: 1, gridResolved: false };
    }
    const ms = performance.now() - s;
    const cards = (body.match(/rc-card result-card/g) || []).length;
    const templates = [...body.matchAll(/<template id="B:(\d+)"/g)].map((m) => m[1]);
    const resolved = new Set([...body.matchAll(/\$RC\("B:(\d+)"/g)].map((m) => m[1]));
    const unresolved = templates.filter((t) => !resolved.has(t)).length;
    const marker = body.includes('data-collection-pending="1"') || body.includes('data-collection-pending="true"');
    const metaResolved = /rc-results-meta"(?!\s*style="visibility:hidden)/.test(body);
    const gridResolved = unresolved === 0 && metaResolved;
    return { q, status: res.status, ms, ttfb, cards, unresolved, marker, gridResolved };
  }),
);
const total = performance.now() - t0;
probing = false;
await probeLoop;
const pct = (arr, p) => {
  const s = [...arr].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))] * 10) / 10;
};
const ms = results.map((r) => r.ms);
const tt = results.map((r) => r.ttfb ?? 0);
console.log(
  JSON.stringify(
    {
      base: BASE,
      total: Math.round(total),
      results: { p50: pct(ms, 0.5), p75: pct(ms, 0.75), p95: pct(ms, 0.95), max: Math.max(...ms) },
      ttfb: { p50: pct(tt, 0.5), p75: pct(tt, 0.75) },
      probe: { p50: pct(probe, 0.5), p75: pct(probe, 0.75), max: Math.max(...probe), samples: probe.length },
      cards: `${results.filter((r) => r.cards > 0).length}/${results.length}`,
      gridResolved: `${results.filter((r) => r.gridResolved).length}/${results.length}`,
      markerPresent: results.filter((r) => r.marker).length,
      unresolved: results.filter((r) => r.unresolved > 0).length,
      detail: results.map(
        (r) =>
          `${r.q}: ${Math.round(r.ms)}ms ttfb=${Math.round(r.ttfb ?? 0)} ${r.status} cards=${r.cards} grid=${r.gridResolved} marker=${r.marker}`,
      ),
    },
    null,
    2,
  ),
);
