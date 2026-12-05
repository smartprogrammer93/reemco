/**
 * REEA-1712 — BinSina hop measurement on the served head.
 *
 * The REEA-1685 handoff could not tell which hop answered: a 40-hit HTML answer
 * and a 24-hit JSON answer looked identical in the served notes. REEA-1712
 * makes the lane note carry `hop`/`hopError`, so this probe reads the same
 * `/api/results-followup` payload QA reads and prints, per term:
 *   - the BinSina note (hits, hop, hopError, error/errorClass),
 *   - a reading: `graphql` (JSON hop answered), `html` (fallback answered),
 *     `none` (no answer), and
 *   - whether `hits > 24`, which proves the HTML fallback produced the rows
 *     (the JSON hop asks for LIVE_SEARCH_HITS_PER_PAGE = 24).
 *
 * It also quotes the served stamp (`/__commit.txt` + `/api/health`) the run
 * measured, so the numbers are attributable to one build.
 *
 * Usage:
 *   node scripts/reea1712-binsina-hop-probe.mjs
 *   BASE_URL=http://localhost:3000 node scripts/reea1712-binsina-hop-probe.mjs
 *   TERMS="panadol,vitamin c,soap" CONCURRENCY=1 node scripts/reea1712-binsina-hop-probe.mjs
 *
 * Exit code is non-zero only when a fetch fails; the hop readings are reported,
 * not gated here (the floor belongs to the REEA-1660 spec / QA pass).
 */
const BASE = (process.env.BASE_URL || "https://ns539626.ip-144-217-72.net").replace(/\/$/, "");
const TERMS = (
  process.env.TERMS || "panadol,nurofen,vitamin c,sunscreen,shampoo,toothpaste,soap"
).split(",");
const CONCURRENCY = Number(process.env.CONCURRENCY || 2);
const TIMEOUT_MS = Number(process.env.TIMEOUT_MS || 240000);

let seq = 0;
function headersFor() {
  seq += 1;
  return {
    "X-Reemco-Probe": "1",
    "Accept-Language": "en-KW",
    "user-agent": "Mozilla/5.0 (X11; Linux x86_64) reemco-reea1712-probe/1.0",
    "x-forwarded-for": `10.12.${Math.floor(seq / 250)}.${seq % 250}`,
    // REEA-1712 — force a live fan-out on the stamp under test instead of a
    // fresh-window memo left by the previous build (the notes would otherwise
    // carry the old hop shape).
    cookie: "rc_refresh=1",
  };
}

async function get(path) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE}${path}`, { headers: headersFor(), signal: ctl.signal });
    return { status: res.status, body: await res.text() };
  } finally {
    clearTimeout(timer);
  }
}

async function stamp() {
  const out = {};
  try {
    out.commit_txt = (await get("/__commit.txt")).body.trim();
  } catch (e) {
    out.commit_txt = `ERR ${String(e)}`;
  }
  try {
    out.health = (await get("/api/health")).body.trim();
  } catch (e) {
    out.health = `ERR ${String(e)}`;
  }
  return out;
}

function readingOf(notes) {
  if (notes.length === 0) return "no-note";
  const n = notes[0];
  if (n.error) return `none (${n.errorClass || n.error})`;
  if (n.hop === "graphql") return "graphql";
  if (n.hop === "rest") return n.hits > 24 ? "rest (>24)" : "rest";
  if (n.hop === "html") return n.hits > 24 ? "html (>24)" : "html";
  // Before the REEA-1712 stamp the note has no hop: >24 is still proof.
  return n.hits > 24 ? "html (>24)" : n.hits > 0 ? "<=24 (hop unknown)" : "none";
}

async function one(term) {
  const q = encodeURIComponent(term);
  let page;
  try {
    page = await get(`/results?q=${q}&probe=1`);
  } catch (e) {
    return { term, error: `page: ${String(e)}` };
  }
  let follow;
  try {
    follow = await get(`/api/results-followup?q=${q}&probe=1`);
  } catch (e) {
    return { term, page_http: page.status, error: `followup: ${String(e)}` };
  }
  // A cold fan-out can lose the bounded wait on another worker; the memo it
  // writes serves the same converged snapshot, so the retry is a replay.
  for (let i = 0; i < 6 && follow.body.trim() === "null"; i += 1) {
    await new Promise((r) => setTimeout(r, 5000));
    try {
      follow = await get(`/api/results-followup?q=${q}&probe=1`);
    } catch {
      break;
    }
  }
  let payload = null;
  try {
    payload = JSON.parse(follow.body);
  } catch {}
  const notes = (payload?.notes ?? []).filter((n) => /binsina/i.test(n.merchant));
  return {
    term,
    page_http: page.status,
    follow_http: follow.status,
    binsina_notes: notes,
    binsina_hits: notes.length ? Math.max(...notes.map((n) => n.hits)) : null,
    reading: readingOf(notes),
    products: Array.isArray(payload?.products) ? payload.products.length : null,
  };
}

async function main() {
  console.log(JSON.stringify({ stamp: await stamp(), terms: TERMS }));
  const out = [];
  for (let i = 0; i < TERMS.length; i += CONCURRENCY) {
    const rows = await Promise.all(TERMS.slice(i, i + CONCURRENCY).map(one));
    for (const row of rows) {
      out.push(row);
      console.log(JSON.stringify(row));
    }
  }
  const answered = out.filter((r) => (r.binsina_hits ?? 0) > 0).length;
  const graphql = out.filter((r) => /^graphql/.test(r.reading || "")).length;
  const html = out.filter((r) => /^html/.test(r.reading || "")).length;
  console.log(
    JSON.stringify({
      summary: out.map((r) => `${r.term}:${r.binsina_hits ?? "none"}:${r.reading}`),
      answered,
      graphql_hop: graphql,
      html_hop: html,
      floor_met: answered >= 3,
    }),
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
