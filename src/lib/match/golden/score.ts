/**
 * REEA-1785 — matcher golden-set scoring and matched-card judgement.
 *
 * One place for the two numbers this ticket publishes:
 *  - the golden set (`pairs.jsonl`) scored against the CURRENT merge gate, so
 *    a matcher change has a fixed answer key to regress against;
 *  - a sampled production card judged from evidence that is NOT the matcher
 *    (the retailer's own offer label / listing URL), so the weekly precision
 *    sample is not the matcher grading itself.
 *
 * Pure functions only; the CLI (`scripts/match-golden.ts`) and the test import
 * this module so the score the ticket quotes and the score CI pins are the
 * same computation.
 */
import {
  canonicalFields,
  consumableMergeCompatible,
  sameSkuCompatible,
} from "@/lib/collect/canonical-product";
import { joinBlock } from "@/lib/match/join-guard";
import { variantAxesConflict, variantAxesOf } from "@/lib/match/variant";
import { titleProductClasses } from "@/lib/scope-gate";

export type PairLabel = "same" | "variant" | "different";
export type MergeDecision = "merge" | "separate";

export interface GoldenSide {
  title: string;
  merchant: string;
  lang: "en" | "ar";
  query: string;
  product_id: string;
}

export interface GoldenPair {
  id: string;
  category: string;
  label: PairLabel;
  a: GoldenSide;
  b: GoldenSide;
  note: string;
  /** Capture date of the title corpus the pair was drawn from. */
  captured_at?: string;
}

/**
 * The CATALOG SKU gate Matcher v2 applies to two listings: the join refusal
 * gate (brand, model family, category/accessory/consumable, grocery family),
 * then the canonical tuple INCLUDING colour and pack/capacity, then the narrow
 * consumable rule. Colour-different and pack-different pairs are `variant_of`,
 * not one product row: the golden set labels them `variant`, and the results
 * shelf folds them into one family card with a selector. The price guard is a
 * separate step in the served pipeline; the title-only question this set
 * scores is "would these two listings be one product row".
 */
export function decideMerge(aTitle: string, bTitle: string): MergeDecision {
  if (joinBlock({ title: aTitle }, { title: bTitle }) !== null) return "separate";
  // Matcher v3 — a hard variant axis (capacity/storage/screen/pack/model) or a
  // bundle/single mismatch is never one product row, whatever the titles share.
  if (variantAxesConflict(variantAxesOf(aTitle), variantAxesOf(bTitle))) return "separate";
  const a = canonicalFields(aTitle);
  const b = canonicalFields(bTitle);
  if (sameSkuCompatible(a, b)) return "merge";
  if (consumableMergeCompatible(aTitle, bTitle)) return "merge";
  return "separate";
}

export interface PairOutcome {
  id: string;
  label: PairLabel;
  decision: MergeDecision;
}

export interface GoldenScore {
  total: number;
  by_label: Record<PairLabel, number>;
  merges: number;
  /** Merges whose label is `same` — the SKU-correct merges. */
  strict_true: number;
  /** Merges labelled `same` or `variant` — the family-correct merges. */
  family_true: number;
  /** `different` pairs the gate folded together. */
  false_merges: number;
  /** `variant` pairs folded into one SKU identity. */
  variant_merges: number;
  same_total: number;
  same_merged: number;
  strict_precision: number | null;
  family_precision: number | null;
  same_recall: number | null;
  false_merge_rate: number | null;
  variant_merge_rate: number | null;
  outcomes: PairOutcome[];
}

function rate(n: number, d: number): number | null {
  return d === 0 ? null : n / d;
}

/** Score every pair with the current gate. `outcomes` keeps the per-pair
 *  decisions so a regression can name the pairs that moved. */
export function scoreGolden(pairs: readonly GoldenPair[]): GoldenScore {
  const by_label: Record<PairLabel, number> = { same: 0, variant: 0, different: 0 };
  const outcomes: PairOutcome[] = [];
  let merges = 0;
  let strict_true = 0;
  let family_true = 0;
  let false_merges = 0;
  let variant_merges = 0;
  let same_total = 0;
  let same_merged = 0;
  for (const pair of pairs) {
    by_label[pair.label] += 1;
    if (pair.label === "same") same_total += 1;
    const decision = decideMerge(pair.a.title, pair.b.title);
    outcomes.push({ id: pair.id, label: pair.label, decision });
    if (decision !== "merge") continue;
    merges += 1;
    if (pair.label === "same") {
      strict_true += 1;
      family_true += 1;
      same_merged += 1;
    } else if (pair.label === "variant") {
      family_true += 1;
      variant_merges += 1;
    } else {
      false_merges += 1;
    }
  }
  return {
    total: pairs.length,
    by_label,
    merges,
    strict_true,
    family_true,
    false_merges,
    variant_merges,
    same_total,
    same_merged,
    strict_precision: rate(strict_true, merges),
    family_precision: rate(family_true, merges),
    same_recall: rate(same_merged, same_total),
    false_merge_rate: rate(false_merges, by_label.different),
    variant_merge_rate: rate(variant_merges, by_label.variant),
    outcomes,
  };
}

/* ---------------------------------------------------------------------------
 * Weekly sample — judge a matched card from retailer-side evidence.
 * ------------------------------------------------------------------------- */

export interface SampledOffer {
  merchant: string;
  /** The retailer's own listing label when the feed carries one. */
  label?: string | null;
  url?: string | null;
  price?: number | null;
  currency?: string | null;
}

export interface SampledCard {
  product_id: string;
  title: string;
  query: string;
  offers: SampledOffer[];
}

export type CardJudgement = "correct" | "wrong" | "unknown";

export interface CardVerdict {
  judgement: CardJudgement;
  /** Why, in one line: the evidence that decided it. */
  reason: string;
}

/** Codes a retailer prints in a title: model numbers and part numbers. The
 *  canonical matcher already extracts the manufacturer model number; the
 *  URL slug is scanned for the same shape when a label is absent. */
function evidenceText(offer: SampledOffer): string {
  if (offer.label && offer.label.trim()) return offer.label;
  if (!offer.url) return "";
  try {
    const path = new URL(offer.url).pathname;
    return decodeURIComponent(path).replace(/[-_/]+/g, " ").trim();
  } catch {
    return offer.url.replace(/[-_/]+/g, " ").trim();
  }
}

/** Brands a Kuwait retailer prints in its own title. Used only to decide
 *  whether a card's offer evidence names the SAME brand as the card — the
 *  matcher's canonicalFields is not used here, so an empty-identity bug in the
 *  matcher cannot make the judgement pass itself. */
const BRAND_EVIDENCE: [string, RegExp][] = [
  ["samsung", /samsung/], ["apple", /apple/], ["xiaomi", /xiaomi/], ["honor", /honor/],
  ["realme", /realme/], ["sony", /sony/], ["huawei", /huawei/], ["hisense", /hisense/],
  ["tcl", /\btcl\b/], ["sharp", /sharp/], ["toshiba", /toshiba/], ["philips", /philips/],
  ["kenwood", /kenwood/], ["black+decker", /black[\s+]*(?:and[\s+]*)?decker/], ["wansa", /wansa/],
  ["midea", /midea/], ["panasonic", /panasonic/], ["dyson", /dyson/],
  ["delonghi", /delonghi/], ["krups", /krups/], ["lepresso", /lepresso/],
  ["aerolatte", /aerolatte/], ["eufy", /eufy/], ["govee", /govee/], ["tp-link", /tp[\s-]?link/],
  ["mercusys", /mercusys/], ["zte", /\bzte\b/], ["asus", /asus/], ["canon", /canon/],
  ["epson", /epson/], ["hp", /\bhp\b/], ["ikon", /ikon/], ["taurus", /taurus/],
  ["vestel", /vestel/], ["daewoo", /daewoo/], ["hitachi", /hitachi/], ["waterpik", /waterpik/],
  ["orca", /\borca\b/], ["almarai", /almarai/], ["baraka", /baraka/], ["dove", /dove/],
  ["loreal", /loreal/], ["nivea", /nivea/], ["colgate", /colgate/], ["panadol", /panadol/],
  ["anker", /anker/], ["soundcore", /soundcore/], ["bose", /bose/], ["belkin", /belkin/],
  ["maggi", /maggi/], ["sultan", /sultan/], ["nutricook", /nutricook/], ["lusine", /lusine/],
  ["fanttik", /fanttik/], ["google", /google/], ["microsoft", /microsoft/],
  ["ferrari", /ferrari/], ["ferrero", /ferrero/], ["akai", /akai/], ["uakeen", /uakeen/],
  ["gravastar", /gravastar/], ["yamaha", /yamaha/], ["smartix", /smartix/],
];

function brandOf(text: string): string | null {
  const n = text.toLowerCase();
  for (const [b, re] of BRAND_EVIDENCE) if (re.test(n)) return b;
  return null;
}

function codesOf(text: string): string[] {
  const code = canonicalFields(text).modelNumber;
  return code ? [code] : [];
}

function codesAgree(a: string, b: string): boolean {
  if (a === b) return true;
  return a.includes(b) || b.includes(a);
}

/**
 * Judge one card from evidence the matcher did not produce: each offer's own
 * retailer label / listing URL must carry the card's identity. A code the
 * offer states that disagrees with the card's code is a wrong match; a
 * category class that is disjoint from the card's class is a wrong match;
 * a card with no code and no labelled offers cannot be judged from text.
 */
export function judgeCard(card: SampledCard): CardVerdict {
  const cardCodes = codesOf(card.title);
  const cardClasses = titleProductClasses(card.title);
  const reasons: string[] = [];
  let sawEvidence = false;
  for (const offer of card.offers) {
    const text = evidenceText(offer);
    if (!text) continue;
    sawEvidence = true;
    const cardBrand = brandOf(card.title);
    const offerBrand = brandOf(text);
    if (cardBrand && offerBrand && cardBrand !== offerBrand) {
      reasons.push(`${offer.merchant} is ${offerBrand}, card is ${cardBrand}`);
    }
    const offerCodes = codesOf(text);
    for (const code of offerCodes) {
      if (cardCodes.length === 0) continue;
      if (!cardCodes.some((c) => codesAgree(c, code))) {
        reasons.push(`${offer.merchant} states ${code}, card states ${cardCodes.join("/")}`);
      }
    }
    const offerClasses = titleProductClasses(text);
    if (cardClasses.size > 0 && offerClasses.size > 0) {
      const shared = [...offerClasses].some((c) => cardClasses.has(c));
      if (!shared) {
        reasons.push(`${offer.merchant} is ${[...offerClasses].join("/")}, card is ${[...cardClasses].join("/")}`);
      }
    }
  }
  if (reasons.length > 0) return { judgement: "wrong", reason: reasons.slice(0, 3).join("; ") };
  if (!sawEvidence) return { judgement: "unknown", reason: "no retailer label or URL to check against the card" };
  return { judgement: "correct", reason: "offer evidence agrees with the card identity" };
}

export interface SampleScore {
  sampled: number;
  judged: number;
  correct: number;
  wrong: number;
  unknown: number;
  precision: number | null;
  basis: string;
}

/** Precision over the judged cards of one sample: correct ÷ (correct + wrong).
 *  Unknown cards are reported, never counted as correct. */
export function scoreSample(cards: readonly (SampledCard & { judgement?: CardJudgement | null })[]): SampleScore {
  let judged = 0;
  let correct = 0;
  let wrong = 0;
  let unknown = 0;
  for (const card of cards) {
    if (card.judgement === "correct") {
      judged += 1;
      correct += 1;
    } else if (card.judgement === "wrong") {
      judged += 1;
      wrong += 1;
    } else {
      unknown += 1;
    }
  }
  return {
    sampled: cards.length,
    judged,
    correct,
    wrong,
    unknown,
    precision: judged === 0 ? null : correct / judged,
    basis:
      "precision = correct ÷ (correct + wrong) over the sampled matched cards; " +
      "an unknown card (no retailer label/URL evidence) is reported, never counted as correct",
  };
}
