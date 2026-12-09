/**
 * Matcher v3 — variant axes and bundles (Recovery Plan §3.3 item 2).
 *
 * A product row is one sellable variant. Capacity (kg / L / CFT), storage
 * (GB / TB), screen size, model number and pack size each separate products;
 * colour is the only axis that may differ inside a product family (the family
 * head and its colourways are linked through `products.family_id`).
 *
 * A bundle ("A + B", "bundle", "combo", or a title naming two manufacturer
 * codes) is its own product and never joins a single item.
 *
 * REEA-1884 adds two axes the identity gate was missing: the product JOB
 * (a phone case is not a camera lens protector) and counted features
 * ("3 compartments" is not "2 compartments"). The source's own brand is kept
 * for accessories, because a Torrii lens protector is not an Araree one even
 * when both are "for iPhone 17 Air - Clear".
 *
 * Everything here is read from the fetched titles (and the source's own brand
 * field); nothing is catalog data. `variantAxesConflict` can only REFUSE a
 * join, never create one.
 */
import { canonicalFields, canonicalTokens, modelNumbersAgree } from "@/lib/collect/canonical-product";
import { matchableTitle } from "@/lib/match/normalize";

export interface VariantAxes {
  brand: string;
  modelLine: string;
  platform: string;
  modelNumber: string;
  storage: string;
  capacity: string;
  screenSize: string;
  packSize: string;
  colour: string;
  bundle: boolean;
  /** The accessory/product job the title names ("case", "lens-protector"), or "". */
  job: string;
  /** Counted features the title states ("compartment:3"), or "". */
  count: string;
  /** The source's own brand for an accessory, normalized; "" elsewhere. */
  vendor: string;
  /** The stage/edition the title states ("stage2"), or "". */
  stage: string;
  /** How the product connects when the title says it ("wired"/"wireless"), or "". */
  connectivity: string;
  /** The form/flavour words the title names ("powder","charcoal"), or "". */
  edition: string;
  /** A bare shade/model decimal the title states ("6.31"), or "". */
  shade: string;
}

/** Colour words retailers use as a standalone colourway name. The canonical
 *  colour scan knows them as modifiers ("Midnight Black" → black); when one
 *  stands alone it is still the colour, not part of the model line. */
const STANDALONE_COLOURS = new Set([
  "midnight", "starlight", "sky", "cosmic", "titanium", "phantom",
]);

/** A screen size stated in inches: `6.3"`, `6.9-inch`, `55 inch`. */
const SCREEN_RE = /(\d{1,2}(?:\.\d+)?)\s*(?:[-–]\s*)?(?:inch(?:es)?|in\b(?!\s*[-–]?\s*\d)|["”″])/i;

/** A watch case size stated in millimetres: `46mm`, `41 mm`. Watches are the
 *  only category that states its size class in mm, and a 41 mm and a 46 mm
 *  are different products, exactly like two screen sizes. */
const WATCH_CASE_RE = /\b(\d{2})\s*mm\b/i;
const WATCH_RE = /\bwatch/i;

/** Pack counts: `2 x 400 ml`, `pack of 3`, `24 tablets`, `12 Bottles`,
 *  `6 Pack`, `(2 pack)`, `52 Diapers`, `24's`. */
const PACK_MULTIPLIER_RE = /(?<![\d.,])(\d{1,4})\s*[x×]\s*\d+(?:\.\d+)?\s*(?:ml|l|g|kg|cl|oz)\b/i;
const PACK_OF_RE = /\bpack\s+of\s+(\d{1,4})\b/i;
const PACK_COUNT_RE =
  /(?<![\d.,])(\d{1,4})\s*(?:pcs|pieces?|tablets?|tabs?|sheets?|count|packs?|bottles?|bags?|diapers?|boxes?|box|rolls?|pods?|sachets?|cans?)\b/i;
const PACK_APOSTROPHE_RE = /(?<![\d.,])(\d{1,4})'s\b/i;

/** A second product introduced after "with": a device noun, a charger/cover,
 *  or a manufacturer code. "with 10-Core CPU" and "with Box" are not bundles. */
const DEVICE_NOUNS_RE =
  /\b(washing machine|washer|dryer|refrigerator|fridge|freezer|television|tv|soundbar|speaker|headphones|earbuds|controller|console|game|monitor|laptop|phone|tablet|watch|vacuum|air fryer|oven|microwave|dishwasher|air conditioner|camera|printer|router|keyboard|mouse|ssd|power bank|charger|stand|cover|case|bag)\b/i;

const BUNDLE_WORD_RE = /\b(bundle|combo)\b/i;

/** Manufacturer-code-shaped tokens (letters AND digits, length >= 5) that are
 *  not a storage/capacity spelling. Two of them in one title name two
 *  products, not one. */
const CODE_SHAPE_RE = /^[a-z]{1,6}\d{2,}[a-z0-9]*$|^\d{2,}[a-z]{2,}[a-z0-9]*$/;
const STORAGE_CAPACITY_RE = /^\d+(?:\.\d+)?(?:gb|tb|kg|l|ml|cft|cl|btu|ton)$/;

/** REEA-1884 — the product job a title names. These are the accessory nouns
 *  the catalog merge was folding together: a case, a screen protector and a
 *  camera lens protector are different products even when every one of them is
 *  "for Apple iPhone 17 Air - Clear". Ordered specific-first so a "camera lens
 *  protector" never reads as a plain "protector". */
const JOB_PATTERNS: readonly { id: string; re: RegExp }[] = [
  {
    id: "lens-protector",
    re: /\b(?:camera\s+(?:lens\s+)?protector|camera\s+protector(?:\s+ring)?|camera\s+glass|camera\s+lens\s+(?:protector|film|glass)|lens\s+protector|lens\s+film|bodyglass)\b/i,
  },
  {
    id: "screen-protector",
    re: /\b(?:screen\s+protector|screen\s+guard|tempered\s+glass|glass\s+shield|privacy\s+glass|screen\s+film|screen\s+glass)\b/i,
  },
  { id: "case", re: /\b(?:cases?|covers?|sleeves?|bumpers?|skins?|air\s+fender|wallet\s+case)\b/i },
  { id: "cable", re: /\b(?:cables?|cords?)\b/i },
  { id: "charger", re: /\b(?:chargers?|power\s+adapters?|adapters?|adaptors?|power\s+banks?|charging\s+docks?)\b/i },
  { id: "strap", re: /\b(?:straps?|watch\s+bands?|watch\s+straps?)\b/i },
  { id: "mount", re: /\b(?:mounts?|stands?|holders?|docks?|tripods?|gimbals?|selfie\s+sticks?)\b/i },
  { id: "bag", re: /\b(?:bags?|pouches?)\b/i },
  { id: "stylus", re: /\b(?:stylus|styluses|pencils?)\b/i },
  { id: "keyboard", re: /\bkeyboards?\b/i },
  { id: "mouse", re: /\b(?:mouse\s*pads?|mice|mouse)\b/i },
  { id: "filter", re: /\bfilters?\b/i },
];

/** The product job the title names, or "". */
export function productJobOf(title: string): string {
  const folded = matchableTitle(title);
  for (const { id, re } of JOB_PATTERNS) {
    if (re.test(folded)) return id;
  }
  return "";
}

/** Counted features that make one sellable unit: `3 compartments` is not
 *  `2 compartments`, and a 2-drawer cabinet is not a 3-drawer one. */
const COUNTED_RE =
  /(?<![\d.])(\d{1,3})\s*(compartment|drawer|shelf|shelves|door|seat|burner|tier|blade|slice|speed|wheel|basket|pot|level|zone|step|hole|button|slot|pocket|tray)s?\b/gi;
const COUNTED_SINGULAR: Record<string, string> = {
  shelves: "shelf",
  drawers: "drawer",
  compartments: "compartment",
  doors: "door",
  seats: "seat",
  burners: "burner",
  tiers: "tier",
  blades: "blade",
  slices: "slice",
  speeds: "speed",
  wheels: "wheel",
  baskets: "basket",
  pots: "pot",
  levels: "level",
  zones: "zone",
  steps: "step",
  holes: "hole",
  buttons: "button",
  slots: "slot",
  pockets: "pocket",
  trays: "tray",
};

/** A stable spelling of every counted feature the title states. */
export function countedFeatureOf(title: string): string {
  const folded = matchableTitle(title);
  const found = new Map<string, string>();
  for (const match of folded.matchAll(COUNTED_RE)) {
    const noun = COUNTED_SINGULAR[match[2].toLowerCase()] ?? match[2].toLowerCase();
    found.set(noun, match[1]);
  }
  return [...found.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([noun, count]) => `${noun}:${count}`)
    .join(",");
}

/** A formula or edition stage the title states: `stage 2`, `المرحلة 2`. */
const STAGE_RE = /\bstage\s*[-:]?\s*(\d{1,2})\b|المرحلة\s*(\d{1,2})/i;

/** How the product connects, when the title says it. A wired headset is not
 *  the wireless one, and a Wi-Fi tablet is not the cellular one. A title that
 *  names both (or neither) is unknown, never a conflict. */
const WIRELESS_RE = /\b(?:wireless|wi-?fi|wlan)\b|لاسلكي/i;
const CELLULAR_RE = /\b(?:cellular|lte|4g)\b/i;
const WIRED_RE = /\bwired\b|(?<!ا)سلكي/i;
/** "5G" is cellular unless it is a radio spec ("5G Advanced sensor"). */
const FIVE_G_RE = /\b5g\b/i;
const FIVE_G_SPEC_RE = /\b5g\s+(?:advanced|sensor|optical)\b/i;

function stageOf(title: string): string {
  const match = title.match(STAGE_RE);
  const number = match?.[1] ?? match?.[2];
  return number ? `stage${number}` : "";
}

function connectivityOf(title: string): string {
  const wireless = WIRELESS_RE.test(title);
  const wired = WIRED_RE.test(title);
  const cellular = CELLULAR_RE.test(title) || (FIVE_G_RE.test(title) && !FIVE_G_SPEC_RE.test(title));
  const stated = [wireless, wired, cellular].filter(Boolean).length;
  if (stated !== 1) return "";
  if (wireless) return "wireless";
  if (wired) return "wired";
  return "cellular";
}

/** Form and flavour words that name one sellable variant of an aisle product:
 *  pepper "powder" is not "whole", a "charcoal" toothpaste is not "sparkling",
 *  and a "milder" mouthwash is not the regular one. The list is deliberately
 *  short and unambiguous; a title that states none is unknown. */
const EDITION_WORDS: ReadonlySet<string> = new Set([
  "powder", "whole", "ground", "charcoal", "sparkling", "milder",
  "instant", "decaf", "unsalted", "salted", "diet", "zero",
]);

function editionOf(title: string): string {
  // Scan the words themselves: the canonical tokenizer glues a word to a
  // following figure ("powder75"), which would hide the form.
  const found = new Set<string>();
  for (const match of title.toLowerCase().matchAll(/[a-z]+/g)) {
    if (EDITION_WORDS.has(match[0])) found.add(match[0]);
  }
  return [...found].sort().join(",");
}

/** A bare decimal the title states without a unit ("Caramel 6.31"): a shade or
 *  model code, not a size. A figure followed by a unit is capacity/screen and
 *  is left to those axes. */
const SHADE_RE =
  /\b(\d{1,2}\.\d{1,2})\b(?![\s-]*(?:kg|g|mg|l|ml|cl|mm|cm|m|in\b|inch|tb|gb|w\b|v\b|%|ton))/i;

function shadeOf(title: string): string {
  return title.match(SHADE_RE)?.[1] ?? "";
}

/** One spelling for a source brand: "Araree", "ARAREE" and "Araree " agree. */
export function normalizedBrandKey(value: string | undefined): string {
  if (!value) return "";
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function screenSizeOf(title: string): string {
  // Retailers spell a decimal size with a space where the dot belongs
  // ("13 6 inch"). Fold only a 1–2 digit first number and a single-digit
  // second one: "2024 55 inch" is a year, not 24.55in, and "IdeaPad 5 14
  // inch" is 14in, not 5.14in.
  const folded = title.replace(
    /(?<![\d.])(\d{1,2})\s+(\d)(?!\d)\s*(?:[-–]\s*)?(inch(?:es)?|in\b|["”″])/gi,
    "$1.$2 $3",
  );
  const match = SCREEN_RE.exec(folded);
  if (!match) {
    // A watch's size class is its case diameter, and two case sizes are two
    // products. Keep the range tight: watch cases run ~38–49 mm.
    if (!WATCH_RE.test(folded)) return "";
    const caseMatch = WATCH_CASE_RE.exec(folded);
    if (!caseMatch) return "";
    const mm = Number(caseMatch[1]);
    if (!Number.isFinite(mm) || mm < 20 || mm > 60) return "";
    return `${mm}mm`;
  }
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0 || value > 120) return "";
  return `${value}in`;
}

function packSizeOf(title: string): string {
  for (const re of [PACK_MULTIPLIER_RE, PACK_OF_RE, PACK_COUNT_RE, PACK_APOSTROPHE_RE]) {
    const match = re.exec(title);
    if (match) return String(Number(match[1]));
  }
  return "";
}

/** The manufacturer codes a title prints, deduped. */
function codeTokens(title: string): string[] {
  const codes = new Set<string>();
  for (const token of canonicalTokens(title)) {
    if (token.length < 5) continue;
    if (STORAGE_CAPACITY_RE.test(token)) continue;
    if (!CODE_SHAPE_RE.test(token)) continue;
    codes.add(token);
  }
  return [...codes];
}

/** A second product after "with": a device noun or a code the first product
 *  does not name. */
function withBundle(title: string): boolean {
  const match = /\bwith\b/i.exec(title);
  if (!match) return false;
  const after = title.slice(match.index + match[0].length);
  if (DEVICE_NOUNS_RE.test(after)) return true;
  return codeTokens(after).length > 0;
}

/** True when the title names a bundle rather than one sellable item. */
export function isBundleTitle(title: string): boolean {
  const folded = matchableTitle(title);
  // " + " separates two products; "BLACK+DECKER" is one brand lockup.
  if (/\s\+\s/.test(folded)) return true;
  if (BUNDLE_WORD_RE.test(folded)) return true;
  if (withBundle(folded)) return true;
  // Two manufacturer codes are two products only when a separator actually
  // puts them in different halves of the title ("A & B", "A, B", "A and B").
  const segments = folded.split(/\s*(?:\+|&|\band\b)\s*/i);
  if (segments.length >= 2) {
    const coded = segments.filter((segment) => codeTokens(segment).length > 0).length;
    if (coded >= 2) return true;
  }
  return false;
}

/** The standalone colour a title states, when the canonical colour scan left
 *  the field empty because the word is a modifier ("… - Midnight"). */
function standaloneColourOf(title: string): string {
  for (const token of canonicalTokens(title)) {
    if (STANDALONE_COLOURS.has(token)) return token;
  }
  return "";
}

/** The model line without a standalone colour word that the canonical scan
 *  could not recognize (it would otherwise fork one colourway's family). */
function cleanedModelLine(modelLine: string, colour: string): string {
  if (!colour || !STANDALONE_COLOURS.has(colour)) return modelLine;
  return modelLine
    .split(" ")
    .filter((token) => token !== colour)
    .join(" ")
    .trim();
}

export function variantAxesOf(title: string, sourceBrand?: string): VariantAxes {
  const folded = matchableTitle(title);
  const fields = canonicalFields(folded);
  const colour = fields.color || standaloneColourOf(folded);
  const job = productJobOf(folded);
  return {
    brand: fields.brand,
    modelLine: cleanedModelLine(fields.modelLine, colour),
    platform: fields.platform,
    modelNumber: fields.modelNumber,
    storage: fields.storage,
    capacity: fields.capacity,
    screenSize: screenSizeOf(folded),
    packSize: packSizeOf(folded),
    colour,
    bundle: isBundleTitle(folded),
    job,
    count: countedFeatureOf(folded),
    vendor: job !== "" ? normalizedBrandKey(sourceBrand) : "",
    stage: stageOf(folded),
    connectivity: connectivityOf(folded),
    edition: editionOf(folded),
    shade: shadeOf(folded),
  };
}

/** The family one title belongs to: brand + model line + platform. Colour is
 *  deliberately absent, so its colourways share the family. */
export function familyKeyOf(axes: VariantAxes): string {
  return [axes.brand, axes.modelLine, axes.platform].filter((value) => value !== "").join("|");
}

/** The sellable variant inside that family. */
export function variantKeyOf(axes: VariantAxes): string {
  return [
    axes.modelNumber,
    axes.storage,
    axes.capacity,
    axes.screenSize,
    axes.packSize,
    axes.job,
    axes.count,
    axes.vendor,
    axes.stage,
    axes.connectivity,
    axes.edition,
    axes.shade,
    axes.bundle ? "bundle" : "",
    axes.colour,
  ]
    .filter((value) => value !== "")
    .join("|");
}

function bothStatedDiffer(a: string, b: string): boolean {
  return a !== "" && b !== "" && a !== b;
}

/**
 * True when two listings cannot be one product row because a variant axis
 * disagrees. A missing axis is unknown and never blocks; colour is excluded
 * here because a different colour is a variant of the same family.
 */
export function variantAxesConflict(a: VariantAxes, b: VariantAxes): boolean {
  // A bundle is its own product: it never joins a single item, and two
  // bundles are compared by the rest of their tuple.
  if (a.bundle !== b.bundle) return true;
  if (bothStatedDiffer(a.capacity, b.capacity)) return true;
  if (bothStatedDiffer(a.storage, b.storage)) return true;
  if (bothStatedDiffer(a.screenSize, b.screenSize)) return true;
  if (bothStatedDiffer(a.packSize, b.packSize)) return true;
  // REEA-1884 — a phone case is not a camera lens protector, "3 compartments"
  // is not "2 compartments", and a Torrii accessory is not an Araree one.
  if (bothStatedDiffer(a.job, b.job)) return true;
  if (bothStatedDiffer(a.count, b.count)) return true;
  if (bothStatedDiffer(a.vendor, b.vendor)) return true;
  // A formula stage and a wired/wireless build are different sellable models,
  // not spellings of one: "Stage 2" is not "Stage 3", "wired" is not "wireless".
  if (bothStatedDiffer(a.stage, b.stage)) return true;
  if (bothStatedDiffer(a.connectivity, b.connectivity)) return true;
  if (bothStatedDiffer(a.edition, b.edition)) return true;
  if (bothStatedDiffer(a.shade, b.shade)) return true;
  if (a.modelNumber !== "" && b.modelNumber !== "" && !modelNumbersAgree(a.modelNumber, b.modelNumber)) {
    return true;
  }
  return false;
}

/** True when the two listings state different colours (a family variant). */
export function colourDiffers(a: VariantAxes, b: VariantAxes): boolean {
  return bothStatedDiffer(a.colour, b.colour);
}

/** The axes a catalog row/offer stores for the integrity check. */
export function axesEvidence(axes: VariantAxes): Record<string, string | boolean> {
  return {
    capacity: axes.capacity,
    storage: axes.storage,
    model: axes.modelNumber,
    screen: axes.screenSize,
    pack: axes.packSize,
    bundle: axes.bundle,
    colour: axes.colour,
    job: axes.job,
    count: axes.count,
    vendor: axes.vendor,
    stage: axes.stage,
    connectivity: axes.connectivity,
    edition: axes.edition,
    shade: axes.shade,
    // The family the offer's own title names. A card that absorbed another
    // family (a bed frame on a mattress row) is visible to the repair lane.
    family: [axes.modelLine, axes.platform].filter((value) => value !== "").join("|"),
  };
}
