/**
 * Variant binding for retailer listings (REEA-1891).
 *
 * A storefront that sells one model in several sizes publishes a page that
 * opens on its default variant. An ingester must bind each offer to the
 * variant whose price it actually read; when the source cannot name that
 * variant, the offer is marked `variantUnconfirmed` and never sets a headline
 * "from" price.
 *
 * The matcher reads a product title, so a structured variant attribute is
 * folded into the title it matches on. The display title stays the retailer's
 * own title (`products.display_title`), and `products.title_en` keeps the
 * variant-specific spelling so the next ingest can tell the variants apart.
 */
import type { RawProduct } from "./types";

/**
 * Attribute names that identify a HARD variant axis. Colour is deliberately
 * absent: a colourway is a family variant, and the existing matcher keeps the
 * family together while each colourway keeps its own offer. Only single-valued
 * attributes are folded in: a source that publishes every choice on one
 * record ("256 GB, 512 GB") cannot bind that record to a size.
 */
const VARIANT_KEYS =
  /storage|capacity|screen|size|model|pack|value|region|condition/i;

function fold(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/** Whole tokens only: "1" must not match the "1" inside "17". */
function tokensOf(value: string): string[] {
  return value.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/** True when every token the choice states is a whole token of the title. */
function tokensIn(titleTokens: ReadonlySet<string>, choice: string): boolean {
  const choiceTokens = tokensOf(choice);
  return choiceTokens.length > 0 && choiceTokens.every((token) => titleTokens.has(token));
}

function isSingleVariantValue(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === "" || trimmed.length > 60) return false;
  // Retailers join a configurable record's choices with a comma, a slash or a
  // pipe; any of those means "several variants on one record".
  if (trimmed.includes(",") || trimmed.includes(" / ") || trimmed.includes(" | ")) return false;
  return true;
}

/** The variant descriptors the source states, one value per attribute. */
export function variantDescriptors(attributes: Record<string, string> | undefined): string[] {
  if (!attributes) return [];
  const out: string[] = [];
  for (const [key, value] of Object.entries(attributes)) {
    // Shopify's variant attribute repeats every option, including colour;
    // the option attributes below carry the hard axes on their own.
    if (key === "variant" || !VARIANT_KEYS.test(key)) continue;
    if (!isSingleVariantValue(value)) continue;
    if (out.includes(value.trim())) continue;
    out.push(value.trim());
  }
  return out;
}

/**
 * The title the matcher and the alias table read for this item. It carries
 * every single variant descriptor the source publishes, so a Shopify variant
 * ("256GB / Cosmic Orange") cannot land on the 512 GB card. A descriptor the
 * title already states is not repeated.
 */
export function variantMatchTitle(raw: Pick<RawProduct, "title" | "attributes">): string {
  const title = raw.title.trim();
  const folded = fold(title);
  const parts = variantDescriptors(raw.attributes).filter((value) => {
    const valueFold = fold(value);
    return valueFold !== "" && !folded.includes(valueFold);
  });
  return parts.length > 0 ? `${title} ${parts.join(" ")}` : title;
}

/**
 * True when the source cannot be bound to one sellable variant: a variant
 * attribute publishes several choices and the title does not name one of
 * them. An explicit ingester flag wins: stc's product page sells a capacity
 * matrix but its URL always opens the default configuration.
 */
export function variantUnconfirmedOf(
  raw: Pick<RawProduct, "title" | "attributes" | "variantUnconfirmed">,
): boolean {
  if (raw.variantUnconfirmed === true) return true;
  if (raw.variantUnconfirmed === false) return false;
  const titleTokens = new Set(tokensOf(raw.title));
  for (const [key, value] of Object.entries(raw.attributes ?? {})) {
    if (!VARIANT_KEYS.test(key) || key === "variant") continue;
    if (isSingleVariantValue(value)) continue;
    const choices = value
      .split(/[,|/]/)
      .map((choice) => choice.trim())
      .filter(Boolean);
    if (choices.length < 2) continue;
    // The title picks one of the choices: that is the variant this record
    // sells, even though the source lists the others.
    if (choices.some((choice) => tokensIn(titleTokens, choice))) continue;
    return true;
  }
  return false;
}
