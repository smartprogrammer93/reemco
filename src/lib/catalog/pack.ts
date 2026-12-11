/**
 * Pack size and unit price for the consumable departments (grocery, beauty,
 * pharmacy).
 *
 * A pack is a quantity: grams, millilitres or pieces, multiplied by the
 * multipack count the title states ("6 x 330 ml" is 1,980 ml). The unit price
 * is that quantity against the offer price in the one basis a shopper can
 * compare across stores: KD per kg, per litre, or per 100 pieces.
 *
 * Only mass, volume and count are read here. Storage (GB/TB), screen inches,
 * appliance capacity in CFT, fashion sizes (M, 42, 8.5) and a pharmacy
 * strength in mg are other axes and must not become a pack size.
 */

export type PackBasis = "mass" | "volume" | "count";

export interface SizePack {
  basis: PackBasis;
  /** Total quantity in the base unit: grams, millilitres or pieces. */
  total: number;
  /** Units in the multipack; 1 for a single item. */
  packCount: number;
  /** Quantity of one unit inside the pack. */
  perUnit: number;
  /** Base unit of `total`. */
  unit: "g" | "ml" | "pcs";
  /** Short label for a card, e.g. "6 × 330 ml". */
  label: string;
}

export type UnitPriceBasis = "kg" | "L" | "100ml" | "100pcs";

export interface UnitPrice {
  basis: UnitPriceBasis;
  /** KD per basis unit, 3 decimals. */
  value: number;
}

/** A unit must not run into a following word: "500 gal" is not 500 g, and
 *  "500 ملعقة" is not 500 ml. */
const NOT_LETTER = "(?![a-zء-ي])";

const MASS_UNIT = "(?:kgs?|كجم|كغ|كيلوغرام|كيلو|grams?|gms?|gm|غرام|جرام|g)";
const VOLUME_UNIT =
  "(?:ml|ملل|مل|millilit(?:re|er)s?|litres?|liters?|ltrs?|لتر|ليتر|fl\\s*oz|cl|l|oz)";
const COUNT_UNIT =
  "(?:pcs|pc|pieces?|piece|tablets?|tabs?|capsules?|caps?|sheets?|count|حبات|حبة|أقراص|قرص|كبسولات|كبسولة|قطع|قطعة)";

const MULTIPACK_SIZE_RE = new RegExp(
  `(?<![\\d.,])(\\d{1,4})\\s*[x×]\\s*(\\d+(?:\\.\\d+)?)\\s*(${MASS_UNIT}|${VOLUME_UNIT})${NOT_LETTER}`,
  "i",
);
/** "Pack of 2 1.5 L" states the count without an "x". */
const PACK_OF_SIZE_RE = new RegExp(
  `\\bpack\\s+of\\s+(\\d{1,4})\\s+(\\d+(?:\\.\\d+)?)\\s*(${MASS_UNIT}|${VOLUME_UNIT})${NOT_LETTER}`,
  "i",
);
/** Retailers print the pack the other way round too: "330 ml x 6". */
const MULTIPACK_SIZE_REVERSED_RE = new RegExp(
  `(?<![\\d.,])(\\d+(?:\\.\\d+)?)\\s*(${MASS_UNIT}|${VOLUME_UNIT})\\s*[x×]\\s*(\\d{1,4})(?![\\d.,])${NOT_LETTER}`,
  "i",
);
const MULTIPACK_COUNT_RE = new RegExp(
  `(?:pack\\s+of\\s+)?(?<![\\d.,])(\\d{1,4})\\s*[x×]\\s*(\\d{1,4})\\s*(${COUNT_UNIT})${NOT_LETTER}`,
  "i",
);
/** A single stated size. A weight RANGE is a class, not a pack: a diaper
 *  "Size 5, 12-25 kg" names the baby it fits, not what the pack contains. */
const SIZE_RE = new RegExp(
  `(?<![\\d.,\\-–+])(\\d+(?:\\.\\d+)?)\\s*(${MASS_UNIT}|${VOLUME_UNIT})(?![+\\-–])${NOT_LETTER}`,
  "i",
);
const COUNT_RE = new RegExp(`(?<![\\d.,])(\\d{1,4})\\s*(${COUNT_UNIT})${NOT_LETTER}`, "i");
const COUNT_APOSTROPHE_RE = /(?<![\d.,])(\d{1,4})'s\b/i;

/** A pack count stated beside a single size: "6 pack", "24 pieces",
 *  "12 bottles", "52 diapers". */
const TRAILING_PACK_RE = new RegExp(
  `(?<![\\d.,])(\\d{1,4})\\s*(?:packs?|bottles?|cans?|pieces?|pcs?|bags?|diapers?|tablets?|tabs?|sheets?|rolls?|pods?|sachets?|count|units?)${NOT_LETTER}`,
  "i",
);
/** "Pack of 12" beside a size states the same count without a noun suffix. */
const PACK_OF_COUNT_RE = /\bpack\s+of\s+(\d{1,4})\b/i;

/** Arabic-Indic and Persian-Indic digits spell the same quantity. */
const ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";
const PERSIAN_DIGITS = "۰۱۲۳۴۵۶۷۸۹";

function foldDigits(text: string): string {
  return text
    .replace(/[٠-٩۰-۹]/g, (ch) => {
      const arabic = ARABIC_DIGITS.indexOf(ch);
      return arabic >= 0 ? String(arabic) : String(PERSIAN_DIGITS.indexOf(ch));
    })
    // The Arabic decimal separator is the same quantity as a Latin point.
    .replace(/٫/g, ".");
}

/** "1,5 L" and "1 5 L" are the same decimal size the retailer spelled badly. */
function foldDecimals(text: string): string {
  const units = `${MASS_UNIT}|${VOLUME_UNIT}`;
  // A fraction before a size is a decimal quantity: "1/2 kg" is 0.5 kg.
  const fractions = text.replace(
    new RegExp(`(?<![\\d.])(\\d+)\\s*/\\s*(\\d+)(?=\\s*(?:${units}))`, "gi"),
    (_, numerator: string, denominator: string) => String(Number(numerator) / Number(denominator)),
  );
  return (
    fractions
      // "1,000 g" is a thousands separator, not one gram.
      .replace(/(\d),(\d{3})(?!\d)/g, "$1$2")
      // "1,5 L" is a decimal comma.
      .replace(/(\d),(\d{1,2})(?!\d)/g, "$1.$2")
      // "1 5 L" is a spaced decimal. A pair after "in"/"x"/"of" is not
      // ("2 in 1 3 kg" is 3 kg), a figure glued to a model token is not
      // ("B5 4L" is 4 L, not 5.4 L), and the second figure is a single digit.
      .replace(
        new RegExp(
          `(?<!in\\s)(?<!x\\s)(?<!of\\s)(?<![a-z])(\\d+)\\s+(\\d)(?!\\d)\\s*(${units})${NOT_LETTER}`,
          "gi",
        ),
        "$1.$2 $3",
      )
  );
}

interface UnitScale {
  kind: PackBasis;
  unit: "g" | "ml";
  /** Multiplier to the base unit (g or ml). */
  factor: number;
}

function unitScaleOf(unit: string): UnitScale | null {
  const folded = unit.toLowerCase().replace(/[.\s]/g, "");
  if (/^(?:kgs?|كجم|كغ|كيلوغرام|كيلو)$/.test(folded)) return { kind: "mass", unit: "g", factor: 1000 };
  if (/^(?:grams?|gms?|gm|غرام|جرام|g)$/.test(folded)) return { kind: "mass", unit: "g", factor: 1 };
  if (/^(?:ml|ملل|مل|millilit(?:re|er)s?)$/.test(folded)) return { kind: "volume", unit: "ml", factor: 1 };
  if (/^(?:litres?|liters?|ltrs?|l|لتر|ليتر)$/.test(folded)) return { kind: "volume", unit: "ml", factor: 1000 };
  if (folded === "cl") return { kind: "volume", unit: "ml", factor: 10 };
  // Beauty stores publish fluid ounces; a bare "oz" on a liquid is the same
  // quantity in the shopper's head, so it reads as volume.
  if (folded === "oz" || folded === "floz") return { kind: "volume", unit: "ml", factor: 29.5735 };
  return null;
}

function trimNumber(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

function sizeLabel(basis: PackBasis, total: number, packCount: number, perUnit: number, countNoun: string): string {
  if (basis === "count") {
    const noun = countNoun === "" ? "pcs" : countNoun;
    return packCount > 1 ? `${packCount} × ${perUnit} ${noun}` : `${total} ${noun}`;
  }
  const format = (quantity: number) =>
    quantity >= 1000
      ? `${trimNumber(quantity / 1000)} ${basis === "mass" ? "kg" : "L"}`
      : `${trimNumber(quantity)} ${basis === "mass" ? "g" : "ml"}`;
  if (packCount > 1) return `${packCount} × ${format(perUnit)}`;
  return format(total);
}

function sizePackOf(packCount: number, perUnit: number, unit: string): SizePack | null {
  const scale = unitScaleOf(unit);
  if (!scale || packCount <= 0 || perUnit <= 0) return null;
  const quantity = perUnit * scale.factor;
  const total = quantity * packCount;
  return {
    basis: scale.kind,
    total,
    packCount,
    perUnit: quantity,
    unit: scale.unit,
    label: sizeLabel(scale.kind, total, packCount, quantity, ""),
  };
}

function countPack(packCount: number, perUnit: number, noun: string): SizePack | null {
  if (packCount <= 0 || perUnit <= 0) return null;
  const total = packCount * perUnit;
  const labelNoun = noun === "" ? "pcs" : noun;
  return {
    basis: "count",
    total,
    packCount,
    perUnit,
    unit: "pcs",
    label: sizeLabel("count", total, packCount, perUnit, labelNoun),
  };
}

/**
 * Read the pack size a title states, or null when it states none.
 * A size beats a count: "6 x 330 ml" is a volume, and "24 tablets" is a count.
 */
export function parseSizePack(title: string): SizePack | null {
  const text = foldDecimals(foldDigits(title.toLowerCase()));

  const multipack = MULTIPACK_SIZE_RE.exec(text);
  if (multipack) {
    const pack = sizePackOf(Number(multipack[1]), Number(multipack[2]), multipack[3]);
    if (pack) return pack;
  }

  const packOfSize = PACK_OF_SIZE_RE.exec(text);
  if (packOfSize) {
    const pack = sizePackOf(Number(packOfSize[1]), Number(packOfSize[2]), packOfSize[3]);
    if (pack) return pack;
  }

  const reversed = MULTIPACK_SIZE_REVERSED_RE.exec(text);
  if (reversed) {
    const pack = sizePackOf(Number(reversed[3]), Number(reversed[1]), reversed[2]);
    if (pack) return pack;
  }

  const single = SIZE_RE.exec(text);
  if (single) {
    // The size can sit beside a pack count the earlier patterns do not read
    // ("Coca cola 330ml 6 pack", "Water 330 ml 24 pieces", "Milk 1 L Pack of
    // 4"). Multiply by it, so the unit price is for the whole pack.
    const packOfCount = PACK_OF_COUNT_RE.exec(text);
    const trailing = TRAILING_PACK_RE.exec(text);
    const count = packOfCount ? Number(packOfCount[1]) : trailing ? Number(trailing[1]) : 1;
    const pack = sizePackOf(count, Number(single[1]), single[2]);
    if (pack) return pack;
  }

  const multipackCount = MULTIPACK_COUNT_RE.exec(text);
  if (multipackCount) {
    const pack = countPack(Number(multipackCount[1]), Number(multipackCount[2]), multipackCount[3]);
    if (pack) return pack;
  }

  const singleCount = COUNT_RE.exec(text);
  if (singleCount) {
    const pack = countPack(1, Number(singleCount[1]), singleCount[2]);
    if (pack) return pack;
  }

  const apostrophe = COUNT_APOSTROPHE_RE.exec(text);
  if (apostrophe) {
    const pack = countPack(1, Number(apostrophe[1]), "pcs");
    if (pack) return pack;
  }

  return null;
}

/**
 * The pack size of a listing: the source's own structured size attribute
 * first (it is the retailer's statement, not our reading), then the title.
 */
const SIZE_ATTRIBUTE_KEYS = new Set([
  "size",
  "net content",
  "net weight",
  "net volume",
  "volume",
  "weight",
  "pack size",
  "content",
  "quantity",
]);

function packFromAttributes(attributes?: Record<string, string>): SizePack | null {
  for (const [label, value] of Object.entries(attributes ?? {})) {
    if (!SIZE_ATTRIBUTE_KEYS.has(label.trim().toLowerCase())) continue;
    const pack = parseSizePack(value);
    if (pack) return pack;
  }
  return null;
}

export function sizePackOfListing(
  title: string,
  attributes?: Record<string, string>,
): SizePack | null {
  return packFromAttributes(attributes) ?? parseSizePack(title);
}

export interface OfferPack {
  /** The store's own structured size first, then this listing's title. */
  pack: SizePack | null;
  /** True when the structured size and the title state different packs. */
  conflict: boolean;
}

/** A pack must be read from the OFFER's own title or the store's structured
 *  size, never from the merged product title: a card that carries a 5 kg and a
 *  10 kg bag must price each offer against its own pack. */
export function offerPackOfListing(
  title: string,
  attributes?: Record<string, string>,
): OfferPack {
  const fromAttributes = packFromAttributes(attributes);
  const fromTitle = parseSizePack(title);
  const conflict =
    fromAttributes !== null &&
    fromTitle !== null &&
    (fromAttributes.basis !== fromTitle.basis ||
      Math.abs(fromAttributes.total - fromTitle.total) > Math.max(fromAttributes.total, fromTitle.total) * 0.1);
  return { pack: fromAttributes ?? fromTitle, conflict };
}

/**
 * KD per kg / litre / 100 ml / 100 pieces for one offer price. Null when
 * either side is unusable, so a card never prints a unit price it cannot
 * prove. `basis` can move a volume to per 100 ml (fragrance).
 */
export function unitPriceKwd(
  priceKwd: number,
  pack: SizePack,
  basis?: UnitPriceBasis,
): UnitPrice | null {
  if (!Number.isFinite(priceKwd) || priceKwd <= 0) return null;
  if (!Number.isFinite(pack.total) || pack.total <= 0) return null;
  if (pack.basis === "count" && pack.total < 2) return null;

  const natural: UnitPriceBasis =
    pack.basis === "mass" ? "kg" : pack.basis === "volume" ? "L" : "100pcs";
  const chosen =
    basis === "100ml" && pack.basis === "volume"
      ? "100ml"
      : basis === "L" && pack.basis === "volume"
        ? "L"
        : basis === "kg" && pack.basis === "mass"
          ? "kg"
          : basis === "100pcs" && pack.basis === "count"
            ? "100pcs"
            : natural;
  const units =
    chosen === "100ml" || chosen === "100pcs" ? pack.total / 100 : pack.total / 1000;
  const value = priceKwd / units;
  if (!Number.isFinite(value) || value <= 0) return null;
  return { basis: chosen, value: Math.round(value * 1000) / 1000 };
}

export interface OfferUnitPrice {
  unitPrice: UnitPrice | null;
  /** The pack the offer's own evidence states; null when it states none. */
  pack: SizePack | null;
  /** The store's structured size and the title disagree about the pack. */
  conflict: boolean;
}

/** Categories whose volume shoppers compare per 100 ml. */
const PER_100ML_CATEGORIES = new Set(["fragrance"]);

/**
 * The unit price of ONE offer, from that offer's own title and the store's
 * structured size. A basis the category cannot support, or a value outside the
 * category's plausible band, hides the unit price instead of printing a wrong
 * one; the product is logged so the pack parser can be fixed from evidence.
 */
export function unitPriceOfOffer(
  title: string,
  attributes: Record<string, string> | undefined,
  priceKwd: number,
  options: { categorySlug?: string | null; department?: string | null } = {},
): OfferUnitPrice {
  const { pack, conflict } = offerPackOfListing(title, attributes);
  if (!pack) return { unitPrice: null, pack: null, conflict };
  const category = String(options.categorySlug ?? "").trim().toLowerCase();
  const basis: UnitPriceBasis | undefined =
    PER_100ML_CATEGORIES.has(category) && pack.basis === "volume" ? "100ml" : undefined;
  const unitPrice = unitPriceKwd(priceKwd, pack, basis);
  if (!unitPrice || !plausibleUnitPrice(options.department, title, unitPrice)) {
    if (unitPrice && process.env.NODE_ENV !== "test") {
      console.warn(
        `[unit-price] hidden outlier: ${unitPrice.basis} ${unitPrice.value} — ${title}`,
      );
    }
    return { unitPrice: null, pack, conflict };
  }
  return { unitPrice, pack, conflict };
}

interface UnitPriceBound {
  pattern: RegExp;
  exclude?: RegExp;
  bases: readonly UnitPriceBasis[];
  min: number;
  max: number;
}

/** The plausible band a grocery staple's unit price must fall inside. A value
 *  outside it is a pack-parsing error, not a real price. */
const UNIT_PRICE_BOUNDS: readonly UnitPriceBound[] = [
  {
    pattern: /\b(rice|basmati|sella|calrose|jasmine rice|white rice|brown rice)\b/i,
    bases: ["kg"],
    min: 0.2,
    max: 3,
  },
  {
    pattern: /\b(milk|evaporated milk|condensed milk|fresh milk)\b/i,
    exclude: /\b(milk chocolate|chocolate milk|milk powder|milk tea|milk shake|milk frother)\b/i,
    bases: ["kg", "L"],
    min: 0.2,
    max: 3,
  },
];

export function plausibleUnitPrice(
  department: string | null | undefined,
  title: string,
  unitPrice: UnitPrice,
): boolean {
  if (department !== "groceries") return true;
  for (const bound of UNIT_PRICE_BOUNDS) {
    if (!bound.pattern.test(title)) continue;
    if (bound.exclude?.test(title)) continue;
    if (!bound.bases.includes(unitPrice.basis)) continue;
    return unitPrice.value >= bound.min && unitPrice.value <= bound.max;
  }
  return true;
}

/** A regional/import edition the store states in its own title or URL. The
 *  offer is an international-warranty row even when the store defaults to
 *  "official". */
const IMPORT_REGION_SIGNAL =
  /\b(international|global)\b|\b(us|usa|u\.s\.|japanese|hong ?kong|hk|uk|eu|european)\b[\s\S]{0,20}\b(version|import|edition)\b/i;

export function isImportRegionSignal(text: string): boolean {
  return IMPORT_REGION_SIGNAL.test(text);
}

/** Departments where the shopper compares by weight, volume or count. */
export const UNIT_PRICE_DEPARTMENTS: readonly string[] = ["groceries", "beauty-care", "pharmacy-health"];

export function isUnitPriceDepartment(department: string | null | undefined): boolean {
  const slug = String(department ?? "").trim().toLowerCase();
  return UNIT_PRICE_DEPARTMENTS.includes(slug);
}

/** The unit price of one listing, from its stated size or its structured
 *  size attribute. Null when the listing states no usable pack. */
export function unitPriceOfListing(
  title: string,
  attributes: Record<string, string> | undefined,
  priceKwd: number,
): UnitPrice | null {
  const pack = sizePackOfListing(title, attributes);
  return pack ? unitPriceKwd(priceKwd, pack) : null;
}

/**
 * The cheapest unit price across a product's offers, the value a
 * "lowest unit price" sort ranks on. Offers without a parsed size are skipped,
 * never guessed, and bases are never mixed (a KD/kg is not a KD/L).
 */
export function lowestUnitPrice(
  offers: { priceKwd: number; title: string }[],
  attributes?: Record<string, string>,
): UnitPrice | null {
  let best: UnitPrice | null = null;
  for (const offer of offers) {
    const pack = sizePackOfListing(offer.title, attributes);
    if (!pack) continue;
    const price = unitPriceKwd(offer.priceKwd, pack);
    if (!price) continue;
    if (!best) {
      best = price;
      continue;
    }
    if (price.basis === best.basis && price.value < best.value) best = price;
  }
  return best;
}
