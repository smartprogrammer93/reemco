#!/usr/bin/env node
/**
 * Offline classification evaluation over the production catalog snapshot.
 *
 *   node --experimental-strip-types --import ./scripts/ts-alias.mjs \
 *     scripts/enrich-eval.mjs run [--snapshot DIR] [--out FILE] [--limit N]
 *
 *   ... diff --base <git-ref> [--out review.md] [--snapshot DIR]
 *   ... diff <decisions-a.jsonl.gz> <decisions-b.jsonl.gz> [--out review.md]
 *
 *   ... score <decisions.jsonl.gz> [--corpus FILE]
 *
 * `run` feeds every product's inputs (title, brand, GTIN, and the store paths
 * the product's offers carry) through `decideProduct` from
 * `src/lib/enrich/eval.ts` — the same function the production backfill calls —
 * and writes one decision per product to `decisions-<rulesVersion>.jsonl.gz`.
 * Each snapshot table is streamed once; nothing is loaded whole.
 *
 * `diff --base <ref>` runs the rules at that commit through a throwaway
 * `git worktree`, runs the current rules, and writes a review of only the
 * products whose placement changed, sampled per from→to move.
 *
 * `score` checks a decisions file against the judged corpus
 * (`src/lib/enrich/judged.jsonl`) and lists the regressions by name.
 *
 * The snapshot lives at /opt/paperclip/snapshots/latest (read-only, outside
 * the repo; see its README.md). `npx tsx scripts/enrich-eval.mjs` works too,
 * but the repo has no tsx dependency, so the commands above use Node's own
 * type stripping and the repo's `@/` alias loader (scripts/ts-alias.mjs,
 * which the other eval scripts use).
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createGunzip, createGzip } from "node:zlib";
import readline from "node:readline";
import { pipeline } from "node:stream/promises";
import { decideProduct } from "@/lib/enrich/eval";
import { sourcePathOf } from "@/lib/enrich/source-map";
import { ENRICHMENT_VERSION } from "@/lib/enrich/taxonomy";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const DEFAULT_SNAPSHOT = "/opt/paperclip/snapshots/latest";
const CORPUS = path.join(ROOT, "src/lib/enrich/judged.jsonl");

function usage() {
  console.log(`usage:
  enrich-eval run [--snapshot DIR] [--out FILE] [--limit N]
  enrich-eval diff --base <git-ref> [--out review.md]
  enrich-eval diff <a.jsonl.gz> <b.jsonl.gz> [--out review.md]
  enrich-eval score <decisions.jsonl.gz> [--corpus FILE] [--holdout PCT]
  enrich-eval gate --base <git-ref> [--snapshot DIR] [--corpus FILE] [--holdout PCT]`);
}

function args(argv) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--base") flags.base = argv[++i];
    else if (arg === "--out") flags.out = argv[++i];
    else if (arg === "--snapshot") flags.snapshot = argv[++i];
    else if (arg === "--corpus") flags.corpus = argv[++i];
    else if (arg === "--holdout") flags.holdout = Number(argv[++i]);
    else if (arg === "--limit") flags.limit = Number(argv[++i]);
    else if (arg === "--help" || arg === "-h") flags.help = true;
    else rest.push(arg);
  }
  return { flags, rest };
}

/** Stream one snapshot table as parsed rows. */
async function* table(dir, name) {
  const file = path.join(dir, `${name}.jsonl.gz`);
  if (!existsSync(file)) throw new Error(`snapshot table missing: ${file}`);
  const lines = readline.createInterface({
    input: createReadStream(file).pipe(createGunzip()),
    crlfDelay: Infinity,
  });
  for await (const line of lines) if (line.trim()) yield JSON.parse(line);
}

/** Read a decisions file back as rows. */
async function* decisions(file) {
  const lines = readline.createInterface({
    input: createReadStream(file).pipe(createGunzip()),
    crlfDelay: Infinity,
  });
  for await (const line of lines) if (line.trim()) yield JSON.parse(line);
}

/** The store paths a product's offers carry, plus the newest one, exactly as
 *  the backfill's SQL would build them (offers joined to each store's own
 *  item, distinct retailer+path). */
async function storePaths(dir) {
  const slugById = new Map();
  for await (const retailer of table(dir, "retailers")) slugById.set(retailer.id, retailer.slug);
  const pathByOffer = new Map();
  for await (const raw of table(dir, "raw_offers")) {
    const payload = raw.payload ?? {};
    const found = sourcePathOf({
      categorySlug: payload.categorySlug ?? null,
      attributes: payload.attributes ?? null,
    });
    if (found) pathByOffer.set(`${raw.retailer_id}|${raw.external_id}`, found);
  }
  const perProduct = new Map();
  for await (const offer of table(dir, "offers")) {
    if (!offer.product_id) continue;
    const found = pathByOffer.get(`${offer.retailer_id}|${offer.external_id}`);
    if (!found) continue;
    const retailer = slugById.get(offer.retailer_id);
    if (!retailer) continue;
    let entry = perProduct.get(offer.product_id);
    if (!entry) {
      entry = { pairs: [], latest: null };
      perProduct.set(offer.product_id, entry);
    }
    if (!entry.pairs.some((pair) => pair.retailer === retailer && pair.path === found)) {
      entry.pairs.push({ retailer, path: found });
    }
    const at = Date.parse(offer.fetched_at ?? "") || 0;
    if (!entry.latest || at > entry.latest.at) entry.latest = { at, retailer, path: found };
  }
  return perProduct;
}

async function gtins(dir) {
  const byProduct = new Map();
  for await (const identity of table(dir, "product_identities")) {
    if (identity.kind === "gtin") byProduct.set(identity.product_id, identity.value);
  }
  return byProduct;
}

/** The rules version of the code this process imported. */
function rulesVersion() {
  return ENRICHMENT_VERSION;
}

async function run(flags) {
  const snapshot = flags.snapshot ?? DEFAULT_SNAPSHOT;
  const started = Date.now();
  const paths = await storePaths(snapshot);
  const gtinsByProduct = await gtins(snapshot);
  const out = flags.out ?? path.join(process.cwd(), `decisions-${rulesVersion()}.jsonl.gz`);
  mkdirSync(path.dirname(out), { recursive: true });

  const byDepartment = new Map();
  const bySource = new Map();
  const byStorePath = new Map();
  let products = 0;
  let other = 0;
  let withPath = 0;

  const gzip = createGzip({ level: 9 });
  const sink = createWriteStream(out);
  const writing = pipeline(gzip, sink);
  for await (const product of table(snapshot, "products")) {
    const entry = paths.get(product.id);
    const decision = decideProduct({
      title: product.title_en ?? "",
      brandField: product.brand ?? null,
      gtin: gtinsByProduct.get(product.id) ?? null,
      sourcePairs: entry ? entry.pairs : null,
      latestPath: entry?.latest?.path ?? null,
      latestRetailer: entry?.latest?.retailer ?? null,
    });
    const line = JSON.stringify({
      id: product.id,
      department: decision.department,
      category: decision.category,
      source: decision.source,
      rule: decision.rule,
      title: product.title_en ?? "",
      retailer: decision.retailer,
      path: decision.path,
      accessory: decision.accessory,
    }) + "\n";
    if (!gzip.write(line)) await new Promise((resolve) => gzip.once("drain", resolve));
    products += 1;
    if (decision.category === null) other += 1;
    else byDepartment.set(decision.department, (byDepartment.get(decision.department) ?? 0) + 1);
    if (decision.department === "other") byDepartment.set("other", (byDepartment.get("other") ?? 0) + 1);
    bySource.set(decision.source, (bySource.get(decision.source) ?? 0) + 1);
    if (decision.path) {
      withPath += 1;
      const key = `${decision.retailer}:${decision.path}`;
      byStorePath.set(key, (byStorePath.get(key) ?? 0) + 1);
    }
    if (flags.limit && products >= flags.limit) break;
  }
  gzip.end();
  await writing;

  const elapsed = (Date.now() - started) / 1000;
  const size = (statSync(out).size / 1024 / 1024).toFixed(1);
  console.log(`run: ${products} products decided in ${elapsed.toFixed(1)} s (${Math.round(products / elapsed)}/s)`);
  console.log(`wrote ${out} (${size} MB, rules version ${rulesVersion()})`);
  console.log(`basis: every product in the snapshot, decided by decideProduct (the backfill's function)`);
  console.log(`\nper department:`);
  for (const [department, count] of [...byDepartment.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${department.padEnd(22)} ${count}`);
  }
  console.log(`\nper source:`);
  for (const [source, count] of [...bySource.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${source.padEnd(22)} ${count}`);
  }
  console.log(`\nOther bucket: ${other}; products with a store path: ${withPath}`);
  return { out, elapsed, products, byDepartment, other };
}

/** A cheap head-noun heuristic for the review: the last word of the title that
 *  is not a number, a unit or a bare model token. Labeled as a heuristic in
 *  the output, never as a judgement. */
function headNoun(title) {
  const tokens = String(title ?? "")
    .toLowerCase()
    .split(/[^a-z\u0600-\u06ff]+/)
    .filter((token) => token.length > 1 && !/^\d+$/.test(token));
  const units = new Set(["ml", "l", "kg", "g", "cm", "mm", "inch", "oz", "pcs", "pc", "pack", "count", "ct", "xl", "xxl", "sm"]);
  for (let i = tokens.length - 1; i >= 0; i -= 1) if (!units.has(tokens[i])) return tokens[i];
  return "(none)";
}

function top(map, count = 3) {
  return [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, count);
}

function placement(decision) {
  return `${decision.department}/${decision.category ?? "other"}`;
}

/** Compare two decisions files; write the review and print the summary. */
async function diff(aFile, bFile, flags) {
  const before = new Map();
  for await (const decision of decisions(aFile)) before.set(decision.id, decision);
  const moves = new Map();
  let changed = 0;
  let samePlacement = 0;
  for await (const decision of decisions(bFile)) {
    const previous = before.get(decision.id);
    if (!previous) continue;
    const from = placement(previous);
    const to = placement(decision);
    if (from === to) {
      if (previous.source !== decision.source || previous.rule !== decision.rule) samePlacement += 1;
      continue;
    }
    changed += 1;
    let move = moves.get(`${from} -> ${to}`);
    if (!move) {
      move = { from, to, count: 0, paths: new Map(), nouns: new Map(), samples: [] };
      moves.set(`${from} -> ${to}`, move);
    }
    move.count += 1;
    const store = decision.path ? `${decision.retailer}:${decision.path}` : (previous.path ? `${previous.retailer}:${previous.path}` : "(no store path)");
    move.paths.set(store, (move.paths.get(store) ?? 0) + 1);
    const noun = headNoun(decision.title);
    move.nouns.set(noun, (move.nouns.get(noun) ?? 0) + 1);
    if (move.samples.length < 30) {
      move.samples.push({ id: decision.id, title: decision.title, store, ruleFrom: previous.rule, ruleTo: decision.rule });
    }
  }

  const ranked = [...moves.values()].sort((a, b) => b.count - a.count);
  const lines = [];
  lines.push(`# Rules review: ${path.basename(aFile)} -> ${path.basename(bFile)}`);
  lines.push("");
  lines.push(`Basis: every product in both decisions files; ${changed} products changed placement, ${samePlacement} kept their placement but changed source or rule.`);
  lines.push(`Sampling: at most 30 products per from→to move, largest moves first. Store paths and title words are the most common in the move.`);
  lines.push("");
  lines.push("## Summary");
  lines.push("");
  lines.push("| from → to | products | top store paths | top title words |");
  lines.push("| --- | ---: | --- | --- |");
  for (const move of ranked) {
    const stores = top(move.paths).map(([key, n]) => `${key} (${n})`).join("; ") || "—";
    const nouns = top(move.nouns).map(([key, n]) => `${key} (${n})`).join("; ") || "—";
    lines.push(`| ${move.from} → ${move.to} | ${move.count} | ${stores} | ${nouns} |`);
  }
  lines.push("");

  // The product detail is the expensive part; keep the whole file under 500
  // lines by spending a fixed budget on the largest moves.
  let budget = 340;
  lines.push("## Changed products (sampled)");
  lines.push("");
  for (const move of ranked) {
    if (budget <= 0) break;
    const shown = move.samples.slice(0, Math.min(30, budget));
    lines.push(`### ${move.from} → ${move.to} — ${move.count} products (showing ${shown.length})`);
    lines.push("");
    for (const sample of shown) {
      lines.push(`- ${sample.title} — ${sample.store} — ${sample.ruleFrom} → ${sample.ruleTo}`);
    }
    lines.push("");
    budget -= shown.length + 2;
  }
  const out = flags.out ?? path.join(process.cwd(), `review-${path.basename(aFile, ".jsonl.gz")}-to-${path.basename(bFile, ".jsonl.gz")}.md`);
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, lines.join("\n"));
  console.log(`diff: ${changed} products changed placement (${samePlacement} changed source/rule only), ${ranked.length} moves`);
  console.log(`basis: every product in both files; review samples at most 30 per move`);
  console.log(`wrote ${out} (${lines.length} lines)`);
  console.log("");
  for (const move of ranked.slice(0, 15)) console.log(`  ${move.from} → ${move.to}: ${move.count}`);
  if (ranked.length > 15) console.log(`  ... ${ranked.length - 15} more moves in the review file`);
  return { out, changed, ranked };
}

/** Run the rules at another commit through a throwaway git worktree. The
 *  evaluation harness itself (this script and eval.ts) is copied in, so the
 *  base run differs only by the rules it imports. */
function runBase(ref, flags) {
  const rev = spawnSync("git", ["rev-parse", "--verify", `${ref}^{commit}`], { cwd: ROOT, encoding: "utf8" });
  if (rev.status !== 0) throw new Error(`--base ${ref}: not a commit (${rev.stderr.trim()})`);
  const sha = rev.stdout.trim();
  const worktree = path.join(os.tmpdir(), `enrich-eval-base-${sha.slice(0, 12)}`);
  rmSync(worktree, { recursive: true, force: true });
  const add = spawnSync("git", ["worktree", "add", "--detach", worktree, sha], { cwd: ROOT, encoding: "utf8" });
  if (add.status !== 0) throw new Error(`--base ${ref}: worktree add failed (${add.stderr.trim()})`);
  try {
    copyFileSync(path.join(HERE, "enrich-eval.mjs"), path.join(worktree, "scripts", "enrich-eval.mjs"));
    copyFileSync(path.join(ROOT, "src/lib/enrich/eval.ts"), path.join(worktree, "src/lib/enrich/eval.ts"));
    const out = path.join(os.tmpdir(), `decisions-${sha.slice(0, 12)}.jsonl.gz`);
    console.log(`--base ${ref} (${sha.slice(0, 12)}): running the rules at that commit`);
    const child = spawnSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "--import",
        "./scripts/ts-alias.mjs",
        path.join(worktree, "scripts", "enrich-eval.mjs"),
        "run",
        "--snapshot",
        flags.snapshot ?? DEFAULT_SNAPSHOT,
        "--out",
        out,
      ],
      { cwd: worktree, stdio: "inherit", encoding: "utf8" },
    );
    if (child.status !== 0) throw new Error(`--base ${ref}: base run failed`);
    return out;
  } finally {
    spawnSync("git", ["worktree", "remove", "--force", worktree], { cwd: ROOT, encoding: "utf8" });
  }
}

/** Evaluate a decisions file against the judged corpus. */
/** FNV-1a on the product id: the held-out slice is fixed by the id, not by
 *  the rules, so a rule change cannot be fitted to it. */
function isHeldOut(id, pct) {
  let h = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 100) < pct;
}

/** The 95% half-width, in percentage points, of a proportion on n rows. */
function accuracyInterval(correct, n) {
  if (n === 0) return 0;
  const p = correct / n;
  return 1.96 * Math.sqrt((p * (1 - p)) / n) * 100;
}

async function evaluate(decisionsFile, corpusFile, holdoutPct = 20) {
  if (!existsSync(corpusFile)) throw new Error(`score: corpus missing at ${corpusFile}`);
  const corpus = readFileSync(corpusFile, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
  const decided = new Map();
  for await (const decision of decisions(decisionsFile)) decided.set(decision.id, decision);

  const regressions = [];
  const correctIds = new Set();
  const byDepartment = new Map();
  const fit = { correct: 0, judged: 0 };
  const held = { correct: 0, judged: 0 };
  // The acceptance names department and category accuracy separately, so each
  // is tallied on its own: a wrong category is also a wrong placement, but the
  // two bars differ (97% / 90%).
  const deptFit = { correct: 0, judged: 0 };
  const deptHeld = { correct: 0, judged: 0 };
  let correct = 0;
  let judged = 0;
  let missing = 0;
  for (const row of corpus) {
    const decision = decided.get(row.id);
    if (!decision) {
      missing += 1;
      continue;
    }
    judged += 1;
    const got = placement(decision);
    const expected = `${row.department}/${row.category ?? "other"}`;
    const hit = got === expected;
    if (hit) {
      correct += 1;
      correctIds.add(row.id);
    } else {
      regressions.push({ id: row.id, title: row.title, expected, got, rule: decision.rule, note: row.note ?? "" });
    }
    const heldOut = isHeldOut(row.id, holdoutPct);
    const slice = heldOut ? held : fit;
    const deptSlice = heldOut ? deptHeld : deptFit;
    slice.judged += 1;
    if (hit) slice.correct += 1;
    deptSlice.judged += 1;
    if (decision.department === row.department) deptSlice.correct += 1;
    let bucket = byDepartment.get(row.department);
    if (!bucket) {
      bucket = { judged: 0, correct: 0 };
      byDepartment.set(row.department, bucket);
    }
    bucket.judged += 1;
    if (hit) bucket.correct += 1;
  }
  return { correct, judged, missing, regressions, correctIds, byDepartment, fit, held, deptFit, deptHeld, holdoutPct };
}

function reportScore(label, result, corpusFile) {
  const pct = (correct, judged) => (judged ? ((100 * correct) / judged).toFixed(1) : "0.0");
  console.log(
    `${label}: category fit ${result.fit.correct}/${result.fit.judged} (${pct(result.fit.correct, result.fit.judged)}%), ` +
      `held-out ${result.held.correct}/${result.held.judged} (${pct(result.held.correct, result.held.judged)}% ± ${accuracyInterval(result.held.correct, result.held.judged).toFixed(1)} pt)`,
  );
  console.log(
    `${label}: department fit ${result.deptFit.correct}/${result.deptFit.judged} (${pct(result.deptFit.correct, result.deptFit.judged)}%), ` +
      `held-out ${result.deptHeld.correct}/${result.deptHeld.judged} (${pct(result.deptHeld.correct, result.deptHeld.judged)}% ± ${accuracyInterval(result.deptHeld.correct, result.deptHeld.judged).toFixed(1)} pt)`,
  );
  console.log(`basis: the judged corpus at ${path.relative(process.cwd(), corpusFile)} (${result.judged + result.missing} judged products, ${result.missing} not in this decisions file, ${result.holdoutPct}% held out by id hash)`);
  console.log(`\nper department:`);
  for (const [department, bucket] of [...result.byDepartment.entries()].sort((a, b) => b[1].judged - a[1].judged)) {
    console.log(`  ${department.padEnd(22)} ${bucket.correct}/${bucket.judged} (${pct(bucket.correct, bucket.judged)}%)`);
  }
  console.log(`\nregressions (${result.regressions.length}):`);
  for (const regression of result.regressions) {
    console.log(`  ${regression.title} — expected ${regression.expected}, got ${regression.got} (${regression.rule})${regression.note ? ` — ${regression.note}` : ""}`);
  }
}

/** Score a decisions file against the judged corpus. */
async function score(flags, rest) {
  const decisionsFile = rest[0];
  if (!decisionsFile) throw new Error("score: pass a decisions file");
  const corpusFile = flags.corpus ?? CORPUS;
  const result = await evaluate(decisionsFile, corpusFile, flags.holdout ?? 20);
  reportScore("score", result, corpusFile);
  return result;
}

/** The rules-change gate: run the base and the current rules over the fixture,
 *  score both, and fail when a judged row that was correct at the base is
 *  wrong now (or the decisions file no longer covers the corpus). */
async function gate(flags) {
  if (!flags.base) throw new Error("gate: pass --base <ref>");
  const corpusFile = flags.corpus ?? CORPUS;
  const snapshot = flags.snapshot ?? DEFAULT_SNAPSHOT;
  const baseFile = runBase(flags.base, { ...flags, snapshot });
  const current = await run({
    ...flags,
    snapshot,
    out: path.join(os.tmpdir(), `decisions-gate-${process.pid}.jsonl.gz`),
  });
  const base = await evaluate(baseFile, corpusFile, flags.holdout ?? 20);
  const now = await evaluate(current.out, corpusFile, flags.holdout ?? 20);
  reportScore(`base ${flags.base}`, base, corpusFile);
  reportScore("current", now, corpusFile);
  const lost = [...base.correctIds].filter((id) => !now.correctIds.has(id));
  if (lost.length > 0 || now.judged < base.judged) {
    console.error(
      `gate: FAILED — ${lost.length} judged row(s) correct at the base are wrong now` +
        (now.judged < base.judged ? `, and coverage fell from ${base.judged} to ${now.judged}` : ""),
    );
    for (const regression of now.regressions.filter((entry) => lost.includes(entry.id))) {
      console.error(`  ${regression.title} — expected ${regression.expected}, got ${regression.got} (${regression.rule})`);
    }
    process.exitCode = 1;
    return { base, current: now, lost };
  }
  console.log(`gate: PASSED — ${now.correct}/${now.judged} correct; every judged row correct at the base is still correct`);
  return { base, current: now, lost };
}

async function main() {
  const { flags, rest } = args(process.argv.slice(2));
  const command = rest[0];
  if (flags.help || !command) return usage();
  if (command === "run") return run(flags);
  if (command === "score") return score(flags, rest.slice(1));
  if (command === "gate") return gate(flags);
  if (command === "diff") {
    if (flags.base) {
      const baseFile = runBase(flags.base, flags);
      const current = await run({ ...flags, out: undefined });
      return diff(baseFile, current.out, flags);
    }
    if (rest.length < 3) throw new Error("diff: pass two decisions files, or --base <ref>");
    return diff(rest[1], rest[2], flags);
  }
  usage();
  throw new Error(`unknown command: ${command}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
