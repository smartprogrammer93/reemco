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
const CLAUSE_SEP = /\s+[-–—]\s+|\s*[|/]\s*/;

/** Seller promo tails are not a variant: drop them before the descriptor. */
const PROMO_TAIL_RE =
  /(?:tax[\s-]*paid|warrant(?:y|ies)|free|gift|original|\b\d+\s+or\s+more\b|ضمان|ضريبة|هدية|مجان)/i;

/** A unit or a boolean is never the variant a shopper needs on a card. */
const NON_VARIANT_TOKEN_RE = /^(?:yes|no|true|false|inches?|inch|in|cm|mm|ml|l|kg|g)$/i;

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

function titleCase(value: string): string {
  return value.replace(/\b[a-z]/g, (char) => char.toUpperCase());
}

type Clause = { text: string; short: string };

/** The clauses after the head that are not promo and not already visible. */
function clausesOf(rawTitle: string, displayTitle: string): Clause[] {
  const displayNorm = normalize(displayTitle);
  return rawTitle
    .split(CLAUSE_SEP)
    .map((clause) => clause.trim())
    .filter(Boolean)
    .slice(1)
    .filter((clause) => !PROMO_TAIL_RE.test(clause))
    .filter((clause) => !displayNorm.includes(normalize(clause)))
    .map((clause) => ({ text: clause, short: compact(clause, 6) }))
    .filter((clause) => clause.short !== "");
}

/**
 * The progressively more specific tokens this row can show to tell it apart
 * from a sibling that shares its visible title. The shortest meaningful one
 * wins: the retailer's own colour clause ("Deep Blue", "Night Black GP63…"),
 * then the clause after a colourway two rows share, then the last clause (the
 * Greenland case, where the colour is not in the catalog's vocabulary), then
 * the manufacturer code and the full tail as the escalation path.
 */
function descriptorCandidates(
  rawTitle: string,
  displayTitle: string,
  sharedColourClauses: ReadonlySet<string>,
): string[] {
  const displayNorm = normalize(displayTitle);
  if (normalize(rawTitle) === displayNorm) return [];
  const fields = canonicalFields(rawTitle);
  const clauses = clausesOf(rawTitle, displayTitle);
  const out: string[] = [];
  const colourIndex = fields.color
    ? clauses.findIndex((clause) => clause.text.toLowerCase().includes(fields.color))
    : -1;
  const remaining = [...clauses];
  if (colourIndex >= 0) {
    const colourClause = clauses[colourIndex].short;
    // The clause is the retailer's colourway and normally distinguishes the
    // row on its own. It is skipped only when another row carries the exact
    // same clause; then the clause after it must tell them apart.
    if (!sharedColourClauses.has(normalize(colourClause))) out.push(colourClause);
    for (const next of clauses.slice(colourIndex + 1)) {
      out.push(`${colourClause} · ${next.short}`);
    }
    remaining.splice(colourIndex, 1);
  } else if (clauses.length > 0) {
    // The last clause is the retailer's colourway/model-code tail in the live
    // feed ("Clear", "Clear GP63CL006747", "Glacier GP69PLBU6769"). It wins
    // over the device-target clause, so a colourway is never shown as a bare
    // compatibility string.
    const last = clauses[clauses.length - 1];
    if (!PROMO_TAIL_RE.test(last.text)) out.push(last.short);
    remaining.pop();
  } else if (fields.color && !displayNorm.includes(fields.color)) {
    // A space-separated attribute list ("… 6.9 Inch 1 TB 5G Cosmic Orange
    // 6.9 inches Yes") has no clause separator to find the colour clause in.
    // Take the two-word window that contains the colour token, never a unit or
    // boolean, and fall back to the catalog's colour token.
    const dropped = rawTitle
      .split(/\s+/)
      .map((token) => token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
      .filter(
        (token) =>
          token !== "" &&
          !displayNorm.split(/\s+/).includes(token.toLowerCase()) &&
          !PROMO_TAIL_RE.test(token),
      );
    const colourAt = dropped.findIndex((token) =>
      token.toLowerCase().includes(fields.color),
    );
    let colourName: string | undefined;
    if (colourAt >= 0) {
      const colourToken = titleCase(dropped[colourAt]);
      const before = colourAt > 0 ? dropped[colourAt - 1] : "";
      colourName =
        before && /^[a-z]+$/i.test(before) && !NON_VARIANT_TOKEN_RE.test(before)
          ? `${titleCase(before)} ${colourToken}`
          : colourToken;
    }
    if (!colourName) colourName = titleCase(fields.color);
    out.push(colourName);
    // Only meaningful tokens: a bare unit ("inches") or a boolean ("Yes") is
    // never the variant a shopper needs, and the colour words are already in
    // the name.
    const variantTokens = dropped
      .filter((token) => !NON_VARIANT_TOKEN_RE.test(token))
      .filter((token) => !colourName.toLowerCase().includes(token.toLowerCase()))
      .sort(
        (a, b) =>
          (/^[a-z]/i.test(a) ? 0 : 1) - (/^[a-z]/i.test(b) ? 0 : 1) ||
          a.length - b.length,
      );
    for (const token of variantTokens) out.push(`${colourName} · ${token}`);
    for (const token of variantTokens) out.push(token);
  }
  const byLength = remaining.sort(
    (a, b) =>
      a.short.split(/\s+/).length - b.short.split(/\s+/).length ||
      a.short.length - b.short.length,
  );
  for (const clause of byLength) out.push(clause.short);
  if (fields.modelNumber) out.push(fields.modelNumber.toUpperCase());
  out.push(compact(rawTitle, 12));
  return [...new Set(out)];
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
    // A colourway two rows share (the same clause, not merely the same base
    // colour) needs the clause after it on both, so neither card is left with
    // the bare colour.
    const clauseCounts = new Map<string, number>();
    for (const card of group) {
      const colour = canonicalFields(card.rawTitle).color;
      if (!colour) continue;
      const clause = clausesOf(card.rawTitle, card.title).find((entry) =>
        entry.text.toLowerCase().includes(colour),
      );
      if (clause) clauseCounts.set(normalize(clause.short), (clauseCounts.get(normalize(clause.short)) ?? 0) + 1);
    }
    const sharedColourClauses = new Set(
      [...clauseCounts].filter(([, count]) => count > 1).map(([clause]) => clause),
    );
    group.forEach((card, index) => {
      const candidates = descriptorCandidates(
        card.rawTitle,
        card.title,
        sharedColourClauses,
      );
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
