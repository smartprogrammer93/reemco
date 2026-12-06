/**
 * REEA-1785 — matcher golden-set baseline and weekly precision sample.
 *
 *   node --experimental-strip-types --import ./scripts/ts-alias.mjs \
 *     scripts/match-golden.ts --golden [--write-scoreboard]
 *
 *   ... --sample [--limit 200] [--week YYYY-Www]
 *       Samples matched production cards (>=2 KUWAIT retailers on one card) for
 *       judgement and writes docs/match-review/<week>.jsonl. Cards start
 *       `judgement: null`; the reviewer sets `correct`/`wrong` from the
 *       retailer evidence in the same record.
 *
 *   ... --score [--week YYYY-Www] [--use-suggested] [--write-scoreboard]
 *       Computes precision over the judged cards of that week's sample and
 *       appends the row to docs/scoreboard.md. `--use-suggested` scores the
 *       evidence-rule triage (`suggested`) for a week with no human review yet;
 *       the row's basis says so.
 *
 * The golden set is the fixed answer key; the weekly sample is the live
 * population the scoreboard names. Both are scored by the same module
 * (src/lib/match/golden/score.ts) so the number a comment quotes and the
 * number CI pins are one computation.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  judgeCard,
  scoreGolden,
  scoreSample,
  type GoldenPair,
  type SampledCard,
} from "../src/lib/match/golden/score.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GOLDEN = path.join(ROOT, "src/lib/match/golden/pairs.jsonl");
const REVIEW_DIR = path.join(ROOT, "docs/match-review");
const SCOREBOARD = path.join(ROOT, "docs/scoreboard.md");
const BASE = "https://ns539626.ip-144-217-72.net";

/** Queries the weekly sample draws from: broad Kuwait shelf coverage in EN and
 *  AR. Every query is a shopper query, not a probe. */
const SAMPLE_QUERIES: [string, "en" | "ar"][] = [
  ["iphone 17 pro", "en"], ["iphone 16", "en"], ["galaxy s26 ultra", "en"],
  ["galaxy s25", "en"], ["pixel 10", "en"], ["honor phone", "en"],
  ["xiaomi phone", "en"], ["realme", "en"], ["ipad", "en"], ["macbook", "en"],
  ["laptop", "en"], ["airpods", "en"], ["headphones", "en"], ["earbuds", "en"],
  ["speaker", "en"], ["soundbar", "en"], ["tv", "en"], ["monitor", "en"],
  ["camera", "en"], ["air fryer", "en"], ["microwave", "en"], ["blender", "en"],
  ["washing machine", "en"], ["refrigerator", "en"], ["air conditioner", "en"],
  ["vacuum", "en"], ["coffee machine", "en"], ["milk frother", "en"],
  ["iron", "en"], ["kettle", "en"], ["toaster", "en"], ["oven", "en"],
  ["dishwasher", "en"], ["air purifier", "en"], ["fan", "en"],
  ["milk", "en"], ["rice", "en"], ["detergent", "en"], ["toothpaste", "en"],
  ["diapers", "en"], ["shampoo", "en"], ["perfume", "en"], ["dates", "en"],
  ["panadol", "en"], ["ps5", "en"], ["xbox", "en"], ["controller", "en"],
  ["printer", "en"], ["power bank", "en"], ["keyboard", "en"], ["ssd", "en"],
  ["router", "en"], ["smart watch", "en"], ["gaming chair", "en"],
  ["عطر", "ar"], ["جوال", "ar"], ["سماعة", "ar"], ["ساعة", "ar"],
  ["لابتوب", "ar"], ["تلفزيون", "ar"], ["غسالة", "ar"], ["ثلاجة", "ar"],
  ["مكيف", "ar"], ["خلاط", "ar"], ["مكنسة", "ar"], ["حليب", "ar"],
  ["تمر", "ar"], ["قهوة", "ar"], ["طابعة", "ar"], ["راوتر", "ar"],
  // brand + department queries widen the matched-card population; the shelf
  // leads with comparisons, so a brand query is the cheapest way to find cards
  // that carry two Kuwait retailers.
  ["iphone", "en"], ["samsung galaxy", "en"], ["apple watch", "en"], ["lenovo", "en"],
  ["dell", "en"], ["asus", "en"], ["nike", "en"], ["adidas", "en"], ["pampers", "en"],
  ["huggies", "en"], ["dettol", "en"], ["clorox", "en"], ["nestle", "en"], ["kdd", "en"],
  ["nadec", "en"], ["americana", "en"], ["sunbulah", "en"], ["lurpak", "en"],
  ["nescafe", "en"], ["red bull", "en"], ["pepsi", "en"], ["coca cola", "en"],
  ["lays", "en"], ["kitkat", "en"], ["cadbury", "en"], ["oreo", "en"], ["vaseline", "en"],
  ["gillette", "en"], ["oral b", "en"], ["sensodyne", "en"], ["loreal paris", "en"],
  ["maybelline", "en"], ["cerave", "en"], ["la roche posay", "en"], ["bioderma", "en"],
  ["eucerin", "en"], ["baby", "en"], ["chocolate", "en"], ["snacks", "en"],
  ["water bottle", "en"], ["towel", "en"], ["bedding", "en"], ["cookware", "en"],
  ["cutlery", "en"], ["storage", "en"], ["cleaning", "en"], ["laundry", "en"],
  ["hair dryer", "en"], ["straightener", "en"], ["trimmer", "en"], ["massage", "en"],
  ["treadmill", "en"], ["dumbbell", "en"], ["yoga mat", "en"], ["bicycle", "en"],
  ["car seat", "en"], ["stroller", "en"], ["toys", "en"], ["lego", "en"],
  ["backpack", "en"], ["wallet", "en"], ["sunglasses", "en"], ["watch", "en"],
  ["jewelry", "en"], ["gold", "en"], ["abaya", "en"], ["shoes", "en"],
  ["perfume men", "en"], ["oud", "en"], ["bakhoor", "en"], ["سلة", "ar"],
  ["مناديل", "ar"], ["مياه", "ar"], ["شوكولاتة", "ar"], ["حفاضات", "ar"],
];

function arg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] ?? "" : null;
}
function flag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function isoWeek(d: Date): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const year = t.getUTCFullYear();
  const start = new Date(Date.UTC(year, 0, 1));
  const week = Math.ceil((((t.getTime() - start.getTime()) / 86400000) + 1) / 7);
  return `${year}-W${String(week).padStart(2, "0")}`;
}

/* --- deterministic PRNG so a week's sample is reproducible --- */
function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffle<T>(items: T[], seed: number): T[] {
  const rnd = mulberry32(seed);
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function readJsonl<T>(file: string): T[] {
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as T);
}

/* --- production results payload --------------------------------------------
 * REEA-1785 — the results page streams its product cards across SEVERAL
 * `self.__next_f.push` payloads; the old sampler read only the first, so it
 * missed every card and offer that arrived in a later chunk (the Maggi
 * seasoning offer on the AF3500 card was one of them). Merge every chunk by
 * productId and union the offers, exactly as the page does. */
interface ProdProduct {
  productId: string;
  title: string;
  offers?: {
    merchant: string;
    market?: string;
    label?: string | null;
    url?: string;
    price?: number;
    currency?: string;
  }[];
}

function payloadOf(html: string): { products?: ProdProduct[] } | null {
  const pushes = [...html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)];
  const found: ProdProduct[] = [];
  for (const push of pushes) {
    let s: string;
    try {
      s = JSON.parse(push[1]);
    } catch {
      continue;
    }
    for (const line of s.split("\n")) {
      const m = /^([0-9a-f]+):(\{.*)$/.exec(line);
      if (!m || !m[2].startsWith('{"products"')) continue;
      try {
        const data = JSON.parse(m[2]) as { products?: ProdProduct[] };
        if (data.products?.length) found.push(...data.products);
      } catch {
        /* streamed partial line */
      }
    }
  }
  if (!found.length) return null;
  const byId = new Map<string, ProdProduct>();
  for (const p of found) {
    if (!p?.productId) continue;
    const cur = byId.get(p.productId);
    if (!cur) {
      byId.set(p.productId, { ...p, offers: [...(p.offers ?? [])] });
      continue;
    }
    if ((!cur.title || cur.title === "undefined") && p.title) cur.title = p.title;
    for (const o of p.offers ?? []) {
      if (!cur.offers!.some((x) => x.url === o.url)) cur.offers!.push(o);
    }
  }
  return { products: [...byId.values()] };
}

async function fetchCards(query: string, lang: "en" | "ar"): Promise<SampledCard[]> {
  const url = `${BASE}/${lang === "ar" ? "ar/" : ""}results?q=${encodeURIComponent(query)}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          "user-agent": "Reemco-Metrics-Sampler/1.0 (+https://ns539626.ip-144-217-72.net/about)",
        },
      });
      const data = payloadOf(await res.text());
      if (!data?.products?.length) {
        if (attempt < 2) await new Promise((r) => setTimeout(r, 2500));
        continue;
      }
      return data.products
        .filter((p) => p.title)
        .map((p) => ({
          product_id: p.productId,
          title: p.title,
          query,
          offers: (p.offers ?? []).map((o) => ({
            merchant: o.merchant,
            market: o.market ?? null,
            label: o.label ?? null,
            url: o.url ?? null,
            price: o.price ?? null,
            currency: o.currency ?? null,
          })),
        }));
    } catch (e) {
      if (attempt === 2) console.error(`  fetch failed ${query}: ${(e as Error).message}`);
      await new Promise((r) => setTimeout(r, 2500));
    }
  }
  return [];
}

/* --- scoreboard --- */
function writeScoreboardRow(row: string): void {
  const header = "# Reemco scoreboard\n\n";
  const section =
    "## Match precision\n\n" +
    "Weekly sample of matched production cards (>=2 KUWAIT retailers on one card), " +
    "judged from retailer-side evidence. The golden-set baseline is the fixed answer key " +
    "(`src/lib/match/golden/pairs.jsonl`, 500 labelled pairs); weekly rows are the live sample " +
    "(`docs/match-review/<week>.jsonl`).\n\n" +
    "| Week | Population | Judged | Correct | Precision | Basis |\n" +
    "|---|---|---|---|---|---|\n";
  let text = fs.existsSync(SCOREBOARD) ? fs.readFileSync(SCOREBOARD, "utf8") : header + section;
  if (!text.includes("## Match precision")) {
    text = text.replace(/\s*$/, "\n\n") + section;
  }
  if (!text.includes("| Week | Population |")) {
    text = text.replace(
      "## Match precision\n\n",
      "## Match precision\n\n" +
        "| Week | Population | Judged | Correct | Precision | Basis |\n" +
        "|---|---|---|---|---|---|\n",
    );
  }
  text = text.replace(/\s*$/, "\n") + row + "\n";
  fs.writeFileSync(SCOREBOARD, text);
}

function pct(x: number | null): string {
  return x == null ? "n/a" : `${(x * 100).toFixed(1)}%`;
}

function runGolden(): void {
  const pairs = readJsonl<GoldenPair>(GOLDEN);
  const score = scoreGolden(pairs);
  const baseline = process.env.MATCH_PRECISION_FLOOR;
  console.log(`Golden set: ${GOLDEN}`);
  console.log(`Pairs: ${score.total} (same ${score.by_label.same}, variant ${score.by_label.variant}, different ${score.by_label.different})`);
  console.log(`Gate folds: ${score.merges} of ${score.total}`);
  console.log(`Strict SKU precision: ${pct(score.strict_precision)} (${score.strict_true}/${score.merges} merges labelled same)`);
  console.log(`Family precision (scoreboard): ${pct(score.family_precision)} (${score.family_true}/${score.merges} merges labelled same or variant)`);
  console.log(`Same-pair recall: ${pct(score.same_recall)} (${score.same_merged}/${score.same_total})`);
  console.log(`False-merge rate on different pairs: ${pct(score.false_merge_rate)} (${score.false_merges}/${score.by_label.different})`);
  console.log(`Variant-merge rate: ${pct(score.variant_merge_rate)} (${score.variant_merges}/${score.by_label.variant})`);
  const falsePairs = score.outcomes.filter((o) => o.label === "different" && o.decision === "merge");
  if (falsePairs.length) console.log(`False merges: ${falsePairs.map((o) => o.id).join(", ")}`);
  const missed = score.outcomes.filter((o) => o.label === "same" && o.decision === "separate");
  if (missed.length) console.log(`Missed same pairs: ${missed.map((o) => o.id).join(", ")}`);
  if (flag("write-scoreboard")) {
    const week = arg("week") ?? isoWeek(new Date());
    writeScoreboardRow(
      `| ${week} | golden set (${score.total} labelled pairs; ${score.merges} folds) | ${score.merges} | ${score.family_true} | ${pct(score.family_precision)} | baseline: family-correct merges / all merges; strict SKU ${pct(score.strict_precision)}, same-pair recall ${pct(score.same_recall)} |`,
    );
    console.log(`Wrote baseline row to ${SCOREBOARD}`);
  }
  if (baseline != null && score.family_precision != null && score.family_precision < Number(baseline)) {
    console.error(`Family precision ${pct(score.family_precision)} is below MATCH_PRECISION_FLOOR=${baseline}`);
    process.exit(1);
  }
}

async function runSample(): Promise<void> {
  const week = arg("week") ?? isoWeek(new Date());
  const limit = Number(arg("limit") ?? "200");
  const cards: SampledCard[] = [];
  for (const [query, lang] of SAMPLE_QUERIES) {
    const got = await fetchCards(query, lang);
    console.log(`  ${query} (${lang}): ${got.length} cards`);
    cards.push(...got);
    await new Promise((r) => setTimeout(r, 900));
  }
  // Matched cards only: >=2 distinct KUWAIT retailers on one card. A
  // single-retailer card has no merge to judge, and a non-KW store is not on
  // the Kuwait comparison surface.
  const byId = new Map<string, SampledCard>();
  for (const card of cards) {
    const kw = card.offers.filter((o) => o.market === "KW");
    const merchants = new Set(kw.map((o) => o.merchant));
    if (kw.length < 2 || merchants.size < 2) continue;
    const prev = byId.get(card.product_id);
    if (!prev || kw.length > prev.offers.length) byId.set(card.product_id, card);
  }
  const pool = [...byId.values()];
  console.log(`Matched KW-card pool: ${pool.length}`);
  const sampled = shuffle(pool, fnv1a(week)).slice(0, limit);
  const records = sampled.map((card) => {
    const suggested = judgeCard(card);
    return {
      ...card,
      week,
      judgement: null,
      judged_by: null,
      suggested: suggested.judgement,
      suggested_reason: suggested.reason,
    };
  });
  fs.mkdirSync(REVIEW_DIR, { recursive: true });
  const file = path.join(REVIEW_DIR, `${week}.jsonl`);
  fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join("\n") + "\n");
  const counts = { correct: 0, wrong: 0, unknown: 0 };
  for (const r of records) counts[r.suggested] += 1;
  console.log(`Wrote ${records.length} cards to ${file} (pool ${pool.length}, limit ${limit})`);
  console.log(`Evidence-rule suggestion: correct ${counts.correct}, wrong ${counts.wrong}, unknown ${counts.unknown} — set judgement per card before --score, or use --use-suggested for a triage row`);
}

function runScore(): void {
  const week = arg("week") ?? isoWeek(new Date());
  const file = path.join(REVIEW_DIR, `${week}.jsonl`);
  if (!fs.existsSync(file)) {
    console.error(`No sample for ${week}: ${file} (run --sample first)`);
    process.exit(1);
  }
  const cards = readJsonl<SampledCard & { judgement?: "correct" | "wrong" | "unknown" | null; suggested?: "correct" | "wrong" | "unknown" | null }>(file);
  const useSuggested = flag("use-suggested");
  const judged = useSuggested
    ? cards.map((c) => ({ ...c, judgement: c.judgement ?? c.suggested ?? null }))
    : cards;
  const score = scoreSample(judged);
  console.log(`Sample: ${file}`);
  console.log(`Sampled ${score.sampled}, judged ${score.judged} (correct ${score.correct}, wrong ${score.wrong}), unknown ${score.unknown}`);
  console.log(`Match precision: ${pct(score.precision)}`);
  if (flag("write-scoreboard")) {
    const basis = useSuggested
      ? `${score.basis}; judgement source: evidence-rule triage (automated), pending reviewer pass`
      : `${score.basis}; judgement source: reviewer`;
    writeScoreboardRow(
      `| ${week} | production matched KW cards (${score.sampled} sampled) | ${score.judged} | ${score.correct} | ${pct(score.precision)} | ${basis} |`,
    );
    console.log(`Wrote precision row to ${SCOREBOARD}`);
  }
}

if (flag("golden")) runGolden();
else if (flag("sample")) await runSample();
else if (flag("score")) runScore();
else {
  console.error("usage: match-golden.ts --golden | --sample | --score [--write-scoreboard]");
  process.exit(2);
}
