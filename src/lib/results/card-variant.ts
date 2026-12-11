/**
 * Variant disambiguation for the results grid.
 *
 * A catalog row whose cleaned card title drops the retailer's variant tail can
 * render the same visible title as a sibling row. The live Greenland Pro MS
 * case: five colour/device variants have `familyId: null`, so the catalog keeps
 * them as five rows, and the title cleaner keeps only the model head — the grid
 * then paints five cards that look identical, pushing the iPhone 17 Pro Max
 * below them.
 *
 * This module derives a compact variant token from each row's OWN title and
 * appends it only to cards whose visible title collides with another card in
 * the same answer. Presentation-only: no catalog identity, no matcher input,
 * no stored data, no ranking change. A card whose title is already unique is
 * returned untouched, so the 20-query model sample and every ordinary shelf
 * render byte-for-byte.
 */

import { canonicalFields } from "@/lib/ingest/canonical-product";

/** The retailer-title separators that introduce a variant/attribute clause. */
const CLAUSE_SEP = /\s+[-–—]\s+|\s*\|\s*/;

/** Seller promo tails are not a variant: drop them before the descriptor. */
const PROMO_TAIL_RE =
  /(?:tax[\s-]*paid|warrant(?:y|ies)|free|gift|original|\b\d+\s+or\s+more\b|ضمان|ضريبة|هدية|مجان)/i;

export type CardTitleSource = {
  id: string;
  /** The visible title the card would paint today. */
  title: string;
  /** The retailer/catalog title that visible title was derived from. */
  rawTitle: string;
  /** The lead store name, used only as a last-resort distinguisher. */
  store?: string;
};

export type CardTitleResult = {
  title: string;
  /** The variant token the card shows as a chip, when its title was ambiguous. */
  variantChip?: string;
};

function normalize(value: string): string {
  return value.replace(/\s+/g, " ").trim().toLowerCase();
}

/** Keep the first `maxTokens` tokens and drop trailing punctuation. */
function compact(value: string, maxTokens: number): string {
  return value
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, maxTokens)
    .join(" ")
    .replace(/[\s,;:.\-–—|]+$/, "")
    .trim();
}

/**
 * The progressively more specific tokens this row can show to tell it apart
 * from a sibling that shares its visible title. The shortest one wins; the
 * full retailer tail and the manufacturer code are the escalation path.
 */
function descriptorCandidates(rawTitle: string, displayTitle: string): string[] {
  if (normalize(rawTitle) === normalize(displayTitle)) return [];
  const clauses = rawTitle
    .split(CLAUSE_SEP)
    .map((clause) => clause.trim())
    .filter(Boolean);
  const last = clauses[clauses.length - 1] ?? "";
  const out: string[] = [];
  // The last clause is the retailer's colourway/model-code tail in the live
  // feed ("Glacier GP69PLBU6769", "Clear GP63CL006747").
  if (last && !PROMO_TAIL_RE.test(last) && normalize(last) !== normalize(displayTitle)) {
    out.push(compact(last, 6));
  }
  // The clauses after the head also carry the device target ("iPhone 17 Pro
  // Max"), so they are the next step when two rows share a colourway.
  const rest = clauses.slice(1).join(" · ");
  if (rest && normalize(rest) !== normalize(last)) out.push(compact(rest, 10));
  const model = canonicalFields(rawTitle).modelNumber;
  if (model) out.push(model.toUpperCase());
  out.push(compact(rawTitle, 12));
  return [...new Set(out.filter(Boolean))];
}

function appendVariant(title: string, descriptor: string): string {
  return `${title} · ${descriptor}`.trim();
}

/**
 * Make every visible title in one answer unique. Cards whose title is already
 * unique are returned as-is; only a colliding group is rewritten. The chosen
 * descriptor is also returned as the card's variant chip, so a 375 px grid —
 * where the two-line title clamp hides a long tail — still shows the shopper
 * which colour/device variant the card is.
 */
export function disambiguateCardTitles(
  cards: readonly CardTitleSource[],
): Map<string, CardTitleResult> {
  const groups = new Map<string, CardTitleSource[]>();
  for (const card of cards) {
    const key = normalize(card.title);
    const group = groups.get(key);
    if (group) group.push(card);
    else groups.set(key, [card]);
  }

  const out = new Map<string, CardTitleResult>();
  for (const group of groups.values()) {
    if (group.length < 2) {
      for (const card of group) out.set(card.id, { title: card.title });
      continue;
    }
    const used = new Set<string>();
    group.forEach((card, index) => {
      const candidates = descriptorCandidates(card.rawTitle, card.title);
      let descriptor: string | undefined;
      for (const candidate of candidates) {
        if (!used.has(normalize(appendVariant(card.title, candidate)))) {
          descriptor = candidate;
          break;
        }
      }
      // Two truly identical rows (same raw title, same store) still need a
      // visible difference; the store is the last shopper-readable token.
      if (descriptor === undefined && card.store) {
        const storeTitle = `${card.title} · ${card.store}`;
        if (!used.has(normalize(storeTitle))) descriptor = card.store;
      }
      if (descriptor === undefined) {
        // Absolute fallback: keep the title unique even when every token is
        // shared. The row ordinal is stable within this answer.
        descriptor = String(index + 1);
      }
      const title = appendVariant(card.title, descriptor);
      used.add(normalize(title));
      out.set(card.id, { title, variantChip: descriptor });
    });
  }
  return out;
}
