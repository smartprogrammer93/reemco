/**
 * REEA-1646 (R5 honesty, I3) — the price-plausibility guardrail.
 *
 * The shipped cohort sanity pass (REEA-963, lib/collect/price-sanity.ts) flags
 * an offer only when it is 15× off the QUERY-cohort median (and the renderer
 * treats ratio < 0.1 as a possible mismatch). A query cohort is not one
 * product: `samsung galaxy` collected a Xcite "Samsung A57 … 512GB" listing at
 * KD 154.9 beside the real Z Fold7 512GB offers at KD 389.9/399.9/526.7, so the
 * cohort bound (and the 0.1 floor) let the A57 price sit at ratio 0.40 and win
 * the "best effective price" crown. A crowned wrong price costs more trust
 * than a missing lane.
 *
 * This module adds the ONE rule the decision asked for, and nothing else:
 *
 *  - the reference is the CROSS-RETAILER median for the SAME canonical
 *    product. Offers are partitioned by their canonical capacity tier inside
 *    the served card's own grouping (the card IS the canonical product the
 *    pipeline resolved); each tier's median is taken over the retailers that
 *    answered it, one price per retailer (its cheapest offer in that tier).
 *    A tier answered by a single retailer has no cross-retailer evidence and
 *    is skipped. The median is scoped to ONE price market: a legitimate Saudi
 *    price (SAR 3 ≈ KD 0.24 beside a Kuwait KD 1.2) is another market, not an
 *    implausible price, so mixing currencies into one median would suppress
 *    real cheap offers (the REEA-1238 Panadol pair). The live defect this
 *    ticket names is one market (KD 154.9 vs KD 389.9), so it is caught;
 *  - an offer below 0.6× that median is flagged `below_market_median` and is
 *    excluded from the crown / rollups by the shared integrity predicate. It
 *    stays visible with its own price and the "price needs verification"
 *    affordance (the REEA-963 FR-1.3/1.4 contract);
 *  - it is never crowned until a SECOND READ confirms the price: a later pass
 *    (at least PRICE_PLAUSIBILITY_MIN_AGE_MS after the first observation, so a
 *    same-request flush can never confirm itself) that observes the same
 *    retailer listing at the same KWD price AND agrees on the canonical
 *    product identity. A listing that omits the model line is only partially
 *    identified — its price is never confirmed on that partial identity (the
 *    A57 case: model line empty, so it keeps its flag even though the number
 *    is real);
 *  - the 0.1 possible-mismatch floor in lib/sanity-verdict.ts is untouched and
 *    remains the last-resort guard.
 *
 * Live-data fidelity (company data policy): the median, the flags and the
 * confirmation ledger all derive from offers the adapters fetched live for
 * THIS render plus earlier passes' own observations. No bundled catalogue, no
 * absolute KD constant, no second fetch.
 *
 * The ledger is a small bounded JSON file beside the existing last-seen / job
 * snapshots (COLLECT_CACHE_DIR), written atomically and best-effort: a ledger
 * hiccup can only make a flag stay longer, never blank a result.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { effectivePriceKwd } from "@/lib/format";
import { countryForCurrency } from "@/lib/country";
import {
  canonicalFields,
  mergeCompatible,
  storageFromListingUrl,
  type CanonicalFields,
} from "@/lib/collect/canonical-product";
import { normalizedListingUrlOf } from "@/lib/collect/types";
import { medianOf } from "@/lib/collect/price-sanity";
import { COLLECT_CACHE_DIR } from "@/lib/collect/store";

/**
 * The decision's threshold: an offer below this fraction of the same
 * canonical product's cross-retailer median is implausible until confirmed.
 */
export const PRICE_PLAUSIBILITY_RATIO = 0.6;

/**
 * A second read must be a LATER pass, not another flush of the same request
 * (the staged results page calls the grouping pass several times). Ten minutes
 * keeps a transient scrape artefact flagged while letting a genuinely cheap
 * listing confirm on a subsequent query.
 */
export const PRICE_PLAUSIBILITY_MIN_AGE_MS = 10 * 60 * 1000;

/** How long a first observation is kept to serve as a second-read witness. */
const LEDGER_RETENTION_MS = 24 * 60 * 60 * 1000;
/** Bounded ceiling so the ledger cannot grow without limit. */
const MAX_LEDGER_ENTRIES = 4000;
const LEDGER_FILE = "price-plausibility.json";

/** The offer fields the guard reads; SearchHit satisfies this shape. */
export interface PlausibilityHit {
  merchant: string;
  price: number;
  currency: string;
  url: string;
  title: string;
  wasPrice?: number;
}

/** A resolved served card: its canonical identity and the offers it carries. */
export interface PlausibilityGroup<H extends PlausibilityHit> {
  fields: CanonicalFields;
  offers: readonly H[];
}

export interface PlausibilityOutcome<H> {
  /** Offers below the 0.6× median that are NOT confirmed → ratioToMedian. */
  flagged: Map<H, number>;
  /** Offers whose price a later read confirmed; they keep status "ok". */
  confirmed: H[];
  /** Tiers that had at least two retailers and were evaluated. */
  tiersEvaluated: number;
  /** Tiers skipped because only one retailer answered them. */
  tiersSkippedSingleRetailer: number;
}

interface LedgerEntry {
  /** Effective KWD-space price observed at `observedAt`. */
  kwd: number;
  /** Epoch ms of the FIRST observation of this price. */
  observedAt: number;
}

type Ledger = Record<string, LedgerEntry>;

function ledgerFile(dir: string = COLLECT_CACHE_DIR): string {
  return join(dir, LEDGER_FILE);
}

function readLedger(dir?: string): Ledger {
  try {
    const parsed = JSON.parse(readFileSync(ledgerFile(dir), "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Ledger = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const entry = value as Partial<LedgerEntry>;
      if (typeof entry?.kwd === "number" && typeof entry?.observedAt === "number") {
        out[key] = { kwd: entry.kwd, observedAt: entry.observedAt };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeLedger(ledger: Ledger, dir?: string): void {
  try {
    const file = ledgerFile(dir);
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${randomUUID()}.tmp`;
    writeFileSync(tmp, JSON.stringify(ledger));
    renameSync(tmp, file);
  } catch {
    /* best-effort: a write hiccup only delays a confirmation */
  }
}

/** Drop aged entries, then evict oldest-first past the bounded ceiling. */
function pruneLedger(ledger: Ledger, now: number): Ledger {
  const fresh: Ledger = {};
  for (const [key, entry] of Object.entries(ledger)) {
    if (Number.isFinite(entry.observedAt) && now - entry.observedAt <= LEDGER_RETENTION_MS) {
      fresh[key] = entry;
    }
  }
  const keys = Object.keys(fresh);
  if (keys.length <= MAX_LEDGER_ENTRIES) return fresh;
  keys
    .sort((a, b) => fresh[a].observedAt - fresh[b].observedAt)
    .slice(0, keys.length - MAX_LEDGER_ENTRIES)
    .forEach((k) => delete fresh[k]);
  return fresh;
}

/** Test helper: clear the persisted ledger (mirrors resetLastSeenForTests). */
export function resetPricePlausibilityForTests(dir: string = COLLECT_CACHE_DIR): void {
  try {
    writeFileSync(ledgerFile(dir), "{}");
  } catch {
    /* ignore */
  }
}

/** The price market a currency belongs to; unknown currencies stay apart. */
function marketKeyOf(currency: string): string {
  return countryForCurrency(currency) ?? currency.trim().toUpperCase();
}

function priceTolerance(kwd: number): number {
  return Math.max(0.005, Math.abs(kwd) * 0.005);
}

/**
 * A second read confirms a price only when it also agrees on the canonical
 * product. The merge rule allows a partial tuple (a listing that omits a
 * field), which is right for GROUPING — but it is not enough to confirm an
 * anomalous price: the A57 listing omits the model line and must stay flagged
 * even though KD 154.9 is a real A57 price. When the card itself has no model
 * line (grocery/pharmacy lanes), price agreement is the only identity there
 * is, so the extra condition does not apply.
 */
function identityAgrees(card: CanonicalFields, listing: CanonicalFields): boolean {
  if (!mergeCompatible(card, listing)) return false;
  if (card.modelLine.trim() !== "" && listing.modelLine.trim() === "") return false;
  return true;
}

/** The canonical capacity tier an offer belongs to (URL-seeded when the
 *  title omits it, exactly like buildGroups). Empty → one "unsized" tier. */
function tierOf(hit: PlausibilityHit): { tier: string; fields: CanonicalFields } {
  const fields = canonicalFields(hit.title);
  const fromUrl = fields.storage ? "" : storageFromListingUrl(hit.url);
  return {
    tier: fields.storage || fromUrl || "",
    fields: fromUrl ? { ...fields, storage: fromUrl } : fields,
  };
}

/**
 * The one pass. Returns the offers to flag and the ones a later read has
 * confirmed; never mutates the groups. `ratio`/`now`/`minAgeMs`/`dir` are
 * injection points for tests and callers with an explicit render clock.
 */
export function applyPricePlausibilityGuard<H extends PlausibilityHit>(
  groups: ReadonlyArray<PlausibilityGroup<H>>,
  opts: { now?: number; dir?: string; ratio?: number; minAgeMs?: number } = {},
): PlausibilityOutcome<H> {
  const now = opts.now ?? Date.now();
  const ratio = opts.ratio ?? PRICE_PLAUSIBILITY_RATIO;
  const minAgeMs = opts.minAgeMs ?? PRICE_PLAUSIBILITY_MIN_AGE_MS;
  const outcome: PlausibilityOutcome<H> = {
    flagged: new Map<H, number>(),
    confirmed: [],
    tiersEvaluated: 0,
    tiersSkippedSingleRetailer: 0,
  };
  const ledger = readLedger(opts.dir);
  let dirty = false;

  for (const group of groups) {
    const tiers = new Map<string, { hit: H; kwd: number; fields: CanonicalFields }[]>();
    for (const hit of group.offers) {
      const kwd = effectivePriceKwd(hit.price, hit.currency, { wasPrice: hit.wasPrice });
      if (!Number.isFinite(kwd) || kwd <= 0) continue;
      const { tier, fields } = tierOf(hit);
      // The reference is a CROSS-RETAILER median inside ONE price market. A
      // Kuwait shopper's legitimate Saudi price (SAR 3 ≈ KD 0.24 beside a
      // Kuwait KD 1.2) is not an implausible price — it is another market —
      // so mixing currencies in one median would suppress real cheap offers.
      // The live defect (KD 154.9 vs KD 389.9) is one market, so it is caught.
      const market = marketKeyOf(hit.currency);
      const key = `${market}|${tier}`;
      const bucket = tiers.get(key) ?? [];
      bucket.push({ hit, kwd, fields });
      tiers.set(key, bucket);
    }

    for (const [tier, offers] of tiers) {
      // One price per retailer: the cheapest effective offer that retailer
      // lists in this tier. Counting a retailer's other listings twice would
      // let one store's duplicate rows move the reference median.
      const perRetailer = new Map<string, number>();
      for (const o of offers) {
        const merchant = o.hit.merchant.trim().toLowerCase();
        if (!merchant) continue;
        const prev = perRetailer.get(merchant);
        if (prev == null || o.kwd < prev) perRetailer.set(merchant, o.kwd);
      }
      if (perRetailer.size < 2) {
        outcome.tiersSkippedSingleRetailer += 1;
        continue;
      }
      outcome.tiersEvaluated += 1;
      const median = medianOf([...perRetailer.values()]);
      if (!(median > 0)) continue;
      const below = median * ratio;

      for (const o of offers) {
        if (o.kwd >= below) continue;
        const key = `${o.hit.merchant.trim().toLowerCase()}|${normalizedListingUrlOf(o.hit.url)}|${tier}`;
        const prior = ledger[key];
        const priceConfirmed =
          prior != null &&
          Math.abs(prior.kwd - o.kwd) <= priceTolerance(o.kwd) &&
          now - prior.observedAt >= minAgeMs;
        if (priceConfirmed && identityAgrees(group.fields, o.fields)) {
          outcome.confirmed.push(o.hit);
          // Keep the witness so later passes stay confirmed on the same price.
          continue;
        }
        outcome.flagged.set(o.hit, o.kwd / median);
        // Record the FIRST observation of this price only: frequent passes must
        // not keep resetting the witness clock, or the second read never ages.
        if (prior == null || Math.abs(prior.kwd - o.kwd) > priceTolerance(o.kwd)) {
          ledger[key] = { kwd: o.kwd, observedAt: now };
          dirty = true;
        }
      }
    }
  }

  // The staged results page calls this pass several times per request and the
  // sitemap calls it for every query: only touch the disk when an observation
  // actually changed (or pruning dropped entries), never on a pure read.
  const pruned = pruneLedger(ledger, now);
  if (dirty || Object.keys(pruned).length !== Object.keys(ledger).length) {
    writeLedger(pruned, opts.dir);
  }
  return outcome;
}
