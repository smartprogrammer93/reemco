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
 * REEA-1890 adds the axes that decide whether two listings are the SAME
 * sellable unit rather than the same shelf: product form (a headphone is not
 * an earbud), connector (Lightning is not USB-C), mobile network (4G is not
 * 5G), operating system (DOS is not Windows), CPU family (AMD is not Intel),
 * model generation ("Gen 2" is not the first one, "Pro" is not the plain
 * model), a multi-piece set/gift set, and the currency denomination a gift
 * card states. For those axes an absence is NOT compatibility: a stated pack
 * of six against a plain single, or USB-C against an unstated connector, is a
 * conflict, because a wrong merge costs the shopper a wrong price.
 *
 * REEA-1944 adds the transmitter count of a wireless-mic kit: one model name
 * (the DJI Mic Mini 2) is sold as a 1 TX + 1 RX kit and as a 2 TX + 1 RX +
 * charging case kit, and the canonical model line folds both to the same
 * words, so the count is read from the title like a console's medium. A stated
 * 1 never joins a stated 2; an unstated count is unknown.
 *
 * Everything here is read from the fetched titles (and the source's own brand
 * field); nothing is catalog data. `variantAxesConflict` can only REFUSE a
 * join, never create one.
 */
import { canonicalFields, canonicalTokens, isColourToken, modelNumbersAgree } from "@/lib/ingest/canonical-product";
import { deviceCategoryOf } from "@/lib/ingest/category-guard";
import { parseSizePack } from "@/lib/catalog/pack";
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
  /** A fashion size the title states ("m", "42", "2y", "11/12y"), or "". */
  size: string;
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
  /** The product form the title names ("headphones","earbuds","speaker",
   *  "mouse"), or "". A headphone is not an earbud and a speaker is not a
   *  mouse, so two stated forms must agree. */
  form: string;
  /** The connector the title names ("lightning","usb-c","magsafe"), or "". */
  connector: string;
  /** The mobile network generation the title names ("4g","5g","3g"), or "". */
  network: string;
  /** The operating system the title names ("dos","windows","macos"), or "". */
  os: string;
  /** The CPU family the title names ("intel","amd","apple"), or "". */
  cpu: string;
  /** The model generation the title names ("gen2", "gen2-pro", "pro"), or "". */
  generation: string;
  /** True when the title names a multi-piece set/gift set/kit, not one item. */
  set: boolean;
  /** The currency denomination the title states ("50sar"), or "". */
  denomination: string;
  /** The transmitter count a wireless-mic kit states ("1", "2"), or "". A
   *  1 TX + 1 RX kit is not the 2 TX + 1 RX kit, even when both print one
   *  model name (the DJI Mic Mini 2). */
  transmitters: string;
  /** The first letters+digits model code the title prints ("go4", "a17"),
   *  used as the family head when the model line is descriptive only. */
  series: string;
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

/** Pack counts are read by `packSizeOf` below; the patterns live there because
 *  a figure next to a model noun ("Pad 20") is not a count. */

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
  // REEA-1890 — the packing medium/flavour of a tinned or bottled food:
  // tuna in water is not the sunflower-oil one, and olive oil is its own SKU.
  "water", "olive", "sunflower",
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

/** REEA-1890 — the product form a title names. Audio form is read first and
 *  finer than the shelf class (`deviceCategoryOf` puts headphones and earbuds
 *  on one shelf); the classes the shelf table does not name (speaker, mouse,
 *  keyboard, monitor, printer, router, camera) are read here too. */
const FORM_PATTERNS: readonly { id: string; re: RegExp }[] = [
  { id: "earbuds", re: /\b(?:earbuds?|ear ?buds?|in-?ear|air ?pods?|earphones?)\b/i },
  { id: "headphones", re: /\b(?:headphones?|headset|over-?ear|on-?ear)\b/i },
  { id: "speaker", re: /\b(?:speakers?|soundbars?)\b/i },
  { id: "keyboard-mouse", re: /\bkeyboard\b[^,]{0,24}\bmouse\b|\bmouse\b[^,]{0,24}\bkeyboard\b/i },
  { id: "keyboard", re: /\bkeyboards?\b/i },
  { id: "mouse", re: /\b(?:mouse|mice)\b/i },
  { id: "monitor", re: /\bmonitors?\b/i },
  { id: "printer", re: /\bprinters?\b/i },
  { id: "router", re: /\b(?:routers?|access points?)\b/i },
  { id: "camera", re: /\b(?:cameras?|webcams?)\b/i },
];

/** REEA-1930 — a console's medium is its sellable form: a Disc console is
 *  not the Digital one, even when both print the same chassis MPN
 *  (CFI-2016). Without this the identity path joined Wibi's 30th-Anniversary
 *  DIGITAL console onto the PS5 Slim Disc card. A title that names both
 *  ("Disc/Digital compatible") names neither and stays the shelf class. */
function consoleFormOf(folded: string): string {
  const disc = /\b(?:disc|disk)\b|\bblu[\s-]?ray\b/i.test(folded);
  const digital = /\bdigital\b/i.test(folded);
  // A title that states no medium (or both, "Disc/Digital compatible") is
  // unknown, not a third form: an unknown never blocks a join.
  if (disc === digital) return "";
  return disc ? "gaming-console-disc" : "gaming-console-digital";
}

function formOf(title: string): string {
  const folded = matchableTitle(title);
  for (const { id, re } of FORM_PATTERNS) if (re.test(folded)) return id;
  const shelf = deviceCategoryOf(title);
  if (shelf === "gaming-console") return consoleFormOf(folded);
  return shelf ?? "";
}

/** REEA-1890 — the connector a title names. A Lightning AirPods is not the
 *  USB-C one; a cable that ends in both is its own spelling. */
const CONNECTOR_PATTERNS: readonly { id: string; re: RegExp }[] = [
  {
    id: "usb-c-lightning",
    re: /(?:usb[\s-]?c|type[\s-]?c)[^,]{0,24}lightning|lightning[^,]{0,24}(?:usb[\s-]?c|type[\s-]?c)/i,
  },
  { id: "lightning", re: /\blightning\b/i },
  { id: "usb-c", re: /\b(?:usb[\s-]?c|type[\s-]?c)\b/i },
  { id: "usb-a", re: /\busb[\s-]?a\b/i },
  { id: "magsafe", re: /\bmagsafe\b/i },
  { id: "micro-usb", re: /\bmicro[\s-]?usb\b/i },
];

function connectorOf(title: string): string {
  const folded = matchableTitle(title);
  const found = new Set<string>();
  for (const { id, re } of CONNECTOR_PATTERNS) if (re.test(folded)) found.add(id);
  // A title that lists ports ("USB-C / USB-A") names the device's port set,
  // not the connector the product itself uses, so it stays unknown.
  if (found.size === 0) return "";
  if (found.size === 1) return [...found][0];
  if (found.has("usb-c") && found.has("lightning")) return "usb-c-lightning";
  return "";
}

/** REEA-1890 — the mobile network generation a title names. The shelf class
 *  ("cellular") cannot tell 4G from 5G, and a Spark 50 4G is not its 5G twin. */
const NETWORK_PATTERNS: readonly { id: string; re: RegExp }[] = [
  { id: "5g", re: /\b5g\b(?!\s*(?:advanced|sensor|optical))/i },
  { id: "4g", re: /\b4g\b|\blte\b/i },
  { id: "3g", re: /\b3g\b/i },
];

function networkOf(title: string): string {
  const folded = matchableTitle(title);
  for (const { id, re } of NETWORK_PATTERNS) if (re.test(folded)) return id;
  return "";
}

/** REEA-1890 — the operating system a title names. A DOS laptop and a Windows
 *  one are different sellable units, not one model with a footnote. */
const OS_PATTERNS: readonly { id: string; re: RegExp }[] = [
  { id: "windows", re: /\bwindows\b|\bwin\s?1[01]\b/i },
  { id: "dos", re: /\bdos\b/i },
  { id: "macos", re: /\bmac ?os\b|\bos x\b/i },
  { id: "chromeos", re: /\bchrome ?os\b/i },
];

function osOf(title: string): string {
  const folded = matchableTitle(title);
  for (const { id, re } of OS_PATTERNS) if (re.test(folded)) return id;
  return "";
}

/** REEA-1890 — the CPU family a title names. A Ryzen gaming laptop and the
 *  Intel SKU of the same chassis are two products. */
const CPU_PATTERNS: readonly { id: string; re: RegExp }[] = [
  { id: "intel", re: /\bintel\b|\bcore i[3579]\b|\bi[3579][- ]?\d{3,5}\b|\bceleron\b|\bpentium\b/i },
  { id: "amd", re: /\bamd\b|\bryzen\b|\bathlon\b/i },
];

function cpuOf(title: string): string {
  const folded = matchableTitle(title);
  for (const { id, re } of CPU_PATTERNS) if (re.test(folded)) return id;
  return "";
}

/** REEA-1890 — the model generation a title names: "Gen 2" is not the first
 *  one, and a Pro model is not the plain one. A chipset's own generation
 *  ("Snapdragon 4 Gen 4", "Dimensity Gen 3") is a spec of the phone, not a
 *  generation of it, so it is removed before the scan. */
const CHIPSET_GEN_RE =
  /\b(?:snapdragon|dimensity|exynos|helio|kirin|tensor|ryzen|core)\b[^,/]{0,24}\bgen(?:eration)?\s*[-:]?\s*\d{1,2}\b/gi;
const GENERATION_RE = /\bgen(?:eration)?\s*[-:]?\s*(\d{1,2})\b|\b(\d{1,2})(?:st|nd|rd|th)\s*gen\b/i;
const PRO_MODEL_RE = /\bpro\b/i;

function generationOf(title: string): string {
  const folded = matchableTitle(title).replace(CHIPSET_GEN_RE, " ");
  const match = GENERATION_RE.exec(folded);
  const gen = match ? `gen${match[1] ?? match[2]}` : "";
  const pro = PRO_MODEL_RE.test(folded) ? "pro" : "";
  return [gen, pro].filter((value) => value !== "").join("-");
}

/** REEA-1890 — a multi-piece sellable unit: a gift set, a kit, or "3 pcs".
 *  One bottle is not the three-piece gift set of the same fragrance. */
const SET_WORD_RE = /\b(?:set|sets|kit|kits|gift\s*(?:set|box|pack)|collection|combo)\b/i;
const PIECE_SET_RE = /(?<![\d.,])(\d{1,3})\s*(?:pcs|pieces?|pc)\b/i;

function setOf(title: string): boolean {
  if (SET_WORD_RE.test(matchableTitle(title))) return true;
  const match = PIECE_SET_RE.exec(title);
  return match ? Number(match[1]) >= 2 : false;
}

/** REEA-1890 — the denomination a title states. Gift cards and vouchers of 50
 *  and 500 are different products, not one "card"; a game credit of 40,000
 *  coins is not the 3,700,000 one. */
const DENOMINATION_RE =
  /(?<![\d.])(\d{1,7}(?:\.\d{1,3})?)\s*(sar|kd|kwd|usd|aed|egp|ريال|دينار|درهم)\b/i;
const DENOMINATION_PREFIX_RE = /\b(sar|kd|kwd|usd|aed|egp)\s*(\d{1,7}(?:\.\d{1,3})?)(?![\d.])/i;
const COIN_DENOMINATION_RE = /(?<![\d.])(\d{1,7})\s*(?:coins?|كوينز?|نقاط)\b/i;

function denominationOf(title: string): string {
  const folded = matchableTitle(title);
  const suffix = DENOMINATION_RE.exec(folded);
  if (suffix) return `${Number(suffix[1])}${suffix[2].toLowerCase()}`;
  const prefix = DENOMINATION_PREFIX_RE.exec(folded);
  if (prefix) return `${Number(prefix[2])}${prefix[1].toLowerCase()}`;
  const coins = COIN_DENOMINATION_RE.exec(folded);
  if (coins) return `${Number(coins[1])}coin`;
  return "";
}

/** REEA-1944 — the transmitter count a wireless-mic kit states. Retailers sell
 *  one model name (the DJI Mic Mini 2) as a 1 TX + 1 RX kit and as a 2 TX + 1
 *  RX + charging case kit, and the canonical model line folds both to the same
 *  words ("tx1"), so the count is a hard form axis read from the title: like a
 *  console's Disc/Digital medium, a stated 1 and a stated 2 never share a
 *  card. A title that states no count is unknown, not a third kit.
 *
 *  The "TX" abbreviation is only printed by kit listings, but a spelled-out
 *  count must be a kit item: in "DJI Mic Mini 2 Transmitter" the 2 is the
 *  model generation, so the word form is read only when a receiver (a figure)
 *  follows it ("2 Transmitters, 1 Mobile Receiver"). */
const TRANSMITTERS_RE =
  /\b(\d{1,2})\s*(?:x\s*)?(?:tx\b|transmitters?\b(?=\s*(?:[,+&]|and|with)?\s*\d))/i;

export function transmittersOf(title: string): string {
  const match = TRANSMITTERS_RE.exec(matchableTitle(title));
  if (!match) return "";
  const count = Number(match[1]);
  return Number.isFinite(count) && count > 0 ? String(count) : "";
}

/** True when the model line names something beyond the brand and the colour:
 *  "White" is a colourway name, not a model. Two such titles are not enough
 *  evidence to share a card. */
export function hasModelEvidence(axes: VariantAxes): boolean {
  if (
    axes.modelNumber !== "" ||
    axes.platform !== "" ||
    axes.storage !== "" ||
    axes.capacity !== "" ||
    axes.screenSize !== "" ||
    axes.transmitters !== ""
  ) {
    return true;
  }
  return axes.modelLine
    .split(" ")
    .filter((token) => token !== "" && token !== axes.colour && !isColourToken(token))
    .some((token) => token.length > 1);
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

/** A figure glued to a model noun is part of the model, not a count:
 *  "HONOR Pad 20 Tablet" is one tablet, not a 20-pack. */
const MODEL_NOUN_BEFORE = /(?:^|\s)(?:pad|tab|note|pro|max|plus|ultra|mini|air|book|galaxy|iphone|redmi|poco|edge|lite|neo|prime|fold|flip|watch|series)$/i;
const MODEL_NOUN_TRAP = /\b(?:pad|tab|note|pro|max|plus|ultra|mini|air|book)\s+\d{1,4}\b/i;

/** The pack/multipack count a title states, or "" when it names one unit.
 *  Reads the folded title, so Arabic-Indic digits and the Arabic pack words
 *  (`حبة`, `عبوة`, `علبة`, `قطعة`) reach the same number as the Latin ones.
 *  A count of 1 is a single item, not a pack.
 *
 *  The units reader from the pack/unit-price work (REEA-1870) is asked first,
 *  on the raw title: it already folds Arabic units and digits, so "٦ × ٣٣٠ مل"
 *  and "6 x 330 ml" reach the same six-unit pack without a second normalizer
 *  here. */
function packSizeOf(title: string, rawTitle: string): string {
  const stated = parseSizePack(rawTitle);
  if (stated && stated.packCount > 1) return String(stated.packCount);
  // "6 x 330 ml" and "330 ml x 6" both sell six units.
  const multiplier = /(?<![\d.,])(\d{1,4})\s*[x×]\s*\d+(?:\.\d+)?\s*(?:ml|l|g|kg|cl|oz)\b/i.exec(title);
  if (multiplier) return packCountValue(multiplier[1]);
  const reversed = /\d+(?:\.\d+)?\s*(?:ml|l|g|kg|cl|oz)\s*[x×]\s*(\d{1,4})(?![\d.,])/i.exec(title);
  if (reversed) return packCountValue(reversed[1]);
  const packOf = /\bpack\s+of\s+(\d{1,4})\b/i.exec(title);
  if (packOf) return packCountValue(packOf[1]);
  // The count noun may be Arabic ("24 حبه"), where a `\b` is not a boundary.
  const countRe =
    /(?<![\d.,])(\d{1,4})\s*(?:pcs|pieces?|packs?|bottles?|cans?|boxes?|box|rolls?|pods?|sachets?|diapers?|bags?|tablets?|capsules?|units?|count|حبه|حبات|عبوه|عبوات|علبه|علب|قطعه|قطع|كيس|اكياس)(?![\p{L}])/iu;
  const count = countRe.exec(title);
  if (count) {
    const before = title.slice(0, count.index);
    if (!MODEL_NOUN_BEFORE.test(before.trimEnd())) return packCountValue(count[1]);
  }
  const apostrophe = /(?<![\d.,])(\d{1,4})'s\b/i.exec(title);
  if (apostrophe) return packCountValue(apostrophe[1]);
  // A counted unit the units reader understood ("24 حبة", "52 diapers") but
  // no word above matched: the total is the number of units sold. A figure
  // next to a model noun ("Pad 20 Tablet") is not that count.
  if (stated && stated.basis === "count" && stated.total > 1 && !MODEL_NOUN_TRAP.test(title)) {
    return String(stated.total);
  }
  return "";
}

function packCountValue(raw: string): string {
  const count = Number(raw);
  return Number.isFinite(count) && count > 1 ? String(count) : "";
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

/** A garment/shoe/bag/ring noun: the size axis is only read on a title that
 *  names one, so "Size 42" on a TV is a screen class, not a clothing size. */
const FASHION_NOUN_RE =
  /\b(shirts?|t[- ]?shirts?|tees?|dress(?:es)?|jeans|pants|trousers|shorts|skirts?|jackets?|coats?|hoodies?|sweaters?|sweatshirts?|blouses?|tops?|polos?|abayas?|jalabiyas?|kanduras?|shoes?|sneakers?|trainers?|boots?|sandals?|slippers?|heels?|loafers?|moccasins?|flip[- ]?flops?|pyjamas?|pajamas?|underwear|briefs?|boxers?|socks?|swimsuits?|bikinis?|leggings|tights|suits?|blazers?|vests?|cardigans?|jumpsuits?|rompers?|overalls?|dungarees?|scarfs?|scarves|shawls?|gloves?|hats?|caps?|bags?|rings?)\b/i;

const SIZE_LETTER = "xxs|xs|s|m|l|xl|xxl|xxxl|[2-5]xl";

/**
 * The fashion size a title states, or "" when it states none. Explicit
 * "Size 42" / "Size M", kids ages ("2Y", "11/12 Years") and a trailing size
 * token ("… T-Shirt Black M", the folded Shopify size option). A size word
 * before the garment noun ("Small Logo T-Shirt", "Medium Fit Sneakers") is a
 * descriptor, not the size, and is not read.
 */
function fashionSizeOf(title: string): string {
  if (!FASHION_NOUN_RE.test(title)) return "";
  const explicit = new RegExp(
    `\\b(?:size|مقاس|قياس)\\s*[:#-]?\\s*(${SIZE_LETTER}|\\d{1,3}(?:\\.5)?)\\b`,
    "i",
  ).exec(title);
  if (explicit) return explicit[1].toLowerCase();
  const kidsRange = /\b(\d{1,2})\s*[/-]\s*(\d{1,2})\s*(?:y|yrs?|years?)\b/i.exec(title);
  if (kidsRange) return `${kidsRange[1]}/${kidsRange[2]}y`;
  const kid = /\b(\d{1,2})\s*(?:y|yrs?|years?)\b/i.exec(title);
  if (kid) return `${kid[1]}y`;
  const tokens = title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/);
  const last = tokens[tokens.length - 1] ?? "";
  if (new RegExp(`^(${SIZE_LETTER})$`).test(last)) return last;
  if (last === "small") return "s";
  if (last === "medium") return "m";
  if (last === "large") return "l";
  return "";
}

/** Remove the size token from the family's model line, so a size M and a size
 *  L are variants of one family rather than two families. */
function stripFashionSize(modelLine: string, size: string): string {
  if (size === "") return modelLine;
  return modelLine
    .replace(
      new RegExp(`\\bsize\\s*[:#-]?\\s*(?:${SIZE_LETTER}|\\d{1,3}(?:\\.5)?)\\b`, "gi"),
      "",
    )
    .replace(new RegExp(`\\b(${SIZE_LETTER})$`, "i"), "")
    .replace(/\b\d{1,3}(?:\.5)?\s*(?:y|yrs?|years?)$/i, "")
    .replace(/\b\d{1,2}\s*[/-]\s*\d{1,2}\s*(?:y|yrs?|years?)$/i, "")
    .replace(/\b(?:small|medium|large)$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function variantAxesOf(title: string, sourceBrand?: string): VariantAxes {
  const folded = matchableTitle(title);
  const fields = canonicalFields(folded);
  const colour = fields.color || standaloneColourOf(folded);
  const job = productJobOf(folded);
  const size = fashionSizeOf(folded);
  return {
    brand: fields.brand,
    modelLine: stripFashionSize(cleanedModelLine(fields.modelLine, colour), size),
    platform: fields.platform,
    modelNumber: fields.modelNumber,
    storage: fields.storage,
    capacity: fields.capacity,
    screenSize: screenSizeOf(folded),
    packSize: packSizeOf(folded, title),
    size,
    colour,
    bundle: isBundleTitle(folded),
    job,
    count: countedFeatureOf(folded),
    vendor: job !== "" ? normalizedBrandKey(sourceBrand) : "",
    stage: stageOf(folded),
    connectivity: connectivityOf(folded),
    edition: editionOf(folded),
    shade: shadeOf(folded),
    form: formOf(folded),
    connector: connectorOf(folded),
    network: networkOf(folded),
    os: osOf(folded),
    cpu: cpuOf(folded),
    generation: generationOf(folded),
    set: setOf(folded),
    denomination: denominationOf(folded),
    transmitters: transmittersOf(folded),
    series: seriesOf(folded),
  };
}

/** The first letters+digits model code a title prints ("go4", "a17"), or "". */
const SERIES_RE = /^[a-z]{1,8}\d+[a-z0-9]*$/;

function seriesOf(title: string): string {
  for (const token of canonicalTokens(title)) {
    if (token.length < 3) continue;
    if (!SERIES_RE.test(token)) continue;
    return token;
  }
  return "";
}

/** Words that name a shelf, a listing tail or a descriptive adjective, not a
 *  model: a family keyed on one of them groups unrelated products
 *  ("… White", "… 3 pcs", "… Ultra Portable"). */
const GENERIC_HEADS = new Set([
  "set", "pack", "pcs", "piece", "pieces", "new", "edition", "bundle", "combo",
  "original", "genuine", "imported", "offer", "value", "size", "inch", "mm",
  "ultra", "portable", "wireless", "bluetooth", "smart", "digital",
]);

/** The model head a family can be keyed on, or "": the first model token that
 *  is not the brand, a colour, a unit or a generic word. A title whose model
 *  line is only a colour ("… White") has no head. */
export function familyHeadOf(axes: VariantAxes): string {
  const tokens = axes.modelLine
    .split(" ")
    .filter((token) => token !== "" && token !== axes.colour && !isColourToken(token));
  const head = tokens.find((token) => token.length >= 2 && !GENERIC_HEADS.has(token)) ?? "";
  return head;
}

/** The family one title belongs to: brand + model line + platform. Colour is
 *  deliberately absent, so its colourways share the family.
 *
 *  REEA-1890 — a title with no model head (the model line is only a colour or
 *  a descriptive adjective, "… White", "… Ultra Portable") falls back to the
 *  letters+digits series code the title prints ("JBL Go 4" → "go4"): the
 *  "Wireless Portable – White" sibling shares that code with the "Ultra
 *  Portable" one, so a colour variant with a live offer is reachable from its
 *  family's card. A title with neither has NO family; keying it on the brand
 *  alone grouped a Motorola, a Samsung and a hair dryer under one "pink". */
/** The family's model signature: the model words (as a set) and the platform,
 *  WITHOUT the brand. Two spellings of one model, or one listing that omits
 *  the brand, share it. REEA-1930 — identity is the set of model words, not
 *  their order: one console is written "Slim - Disc Console" and "Disc
 *  Console Slim", and an order-sensitive key made each spelling its own
 *  family. */
export function familySignatureOf(axes: VariantAxes): string {
  const head = familyHeadOf(axes);
  const identity =
    head !== "" ? axes.modelLine.split(" ").filter(Boolean).sort().join(" ") : axes.series;
  return [identity, axes.platform].filter((value) => value !== "").join("|");
}

export function familyKeyOf(axes: VariantAxes): string {
  const signature = familySignatureOf(axes);
  if (signature === "") return "";
  return [axes.brand, signature].filter((value) => value !== "").join("|");
}

/** The sellable variant inside that family. */
export function variantKeyOf(axes: VariantAxes): string {
  return [
    axes.modelNumber,
    axes.storage,
    axes.capacity,
    axes.screenSize,
    axes.packSize,
    axes.size,
    axes.job,
    axes.count,
    axes.vendor,
    axes.stage,
    axes.connectivity,
    axes.edition,
    axes.shade,
    axes.form,
    axes.connector,
    axes.network,
    axes.os,
    axes.cpu,
    axes.generation,
    axes.set ? "set" : "",
    axes.denomination,
    axes.transmitters,
    axes.bundle ? "bundle" : "",
    axes.colour,
  ]
    .filter((value) => value !== "")
    .join("|");
}

function bothStatedDiffer(a: string, b: string): boolean {
  return a !== "" && b !== "" && a !== b;
}

/** Any difference on an axis where the stated value changes the sellable unit:
 *  a stated value against nothing, or two different stated values. Two titles
 *  that both state nothing are equal and compatible. */
function unitAxisDiffer(a: string, b: string): boolean {
  return a !== b;
}

/**
 * True when two listings cannot be one product row because a variant axis
 * disagrees. Colour is excluded here because a different colour is a variant
 * of the same family.
 *
 * REEA-1890 — a pack count, a set/gift set, a connector and a model generation
 * are read as one-sided: a stated pack of six against a plain single, a
 * three-piece gift set against the bottle, USB-C against an unstated
 * connector, or "Gen 2" against no generation is a conflict, because the
 * stated value changes the sellable unit and the wrong merge shows a wrong
 * price. Network, OS, CPU family and storage block only when both sides state
 * a different value: a spec the other listing merely omits ("5G" on one iPhone
 * listing, a PS5's port list) is chrome, and refusing every such pair would
 * split the same model across stores — a missing merge is cheaper than a wrong
 * one, but a needless one is not free either.
 */
export function variantAxesConflict(a: VariantAxes, b: VariantAxes): boolean {
  // A bundle is its own product: it never joins a single item, and two
  // bundles are compared by the rest of their tuple.
  if (a.bundle !== b.bundle) return true;
  if (a.set !== b.set) return true;
  // One-sided: a stated value on one side changes the sellable unit.
  if (unitAxisDiffer(a.packSize, b.packSize)) return true;
  if (unitAxisDiffer(a.connector, b.connector)) return true;
  if (unitAxisDiffer(a.generation, b.generation)) return true;
  // Both stated, different: a decided difference.
  if (bothStatedDiffer(a.storage, b.storage)) return true;
  if (bothStatedDiffer(a.network, b.network)) return true;
  if (bothStatedDiffer(a.os, b.os)) return true;
  if (bothStatedDiffer(a.cpu, b.cpu)) return true;
  if (bothStatedDiffer(a.capacity, b.capacity)) return true;
  if (bothStatedDiffer(a.screenSize, b.screenSize)) return true;
  if (bothStatedDiffer(a.size, b.size)) return true;
  if (bothStatedDiffer(a.form, b.form)) return true;
  if (bothStatedDiffer(a.denomination, b.denomination)) return true;
  // REEA-1944 — the transmitter count is a hard form axis: a stated 1 TX kit
  // never joins a stated 2 TX kit, even under one model name. An unstated
  // count is unknown and stays compatible.
  if (bothStatedDiffer(a.transmitters, b.transmitters)) return true;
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
    size: axes.size,
    bundle: axes.bundle,
    colour: axes.colour,
    job: axes.job,
    count: axes.count,
    vendor: axes.vendor,
    stage: axes.stage,
    connectivity: axes.connectivity,
    edition: axes.edition,
    shade: axes.shade,
    form: axes.form,
    connector: axes.connector,
    network: axes.network,
    os: axes.os,
    cpu: axes.cpu,
    generation: axes.generation,
    set: axes.set,
    denomination: axes.denomination,
    transmitters: axes.transmitters,
    // The family the offer's own title names. A card that absorbed another
    // family (a bed frame on a mattress row) is visible to the repair lane.
    family: [axes.modelLine, axes.platform].filter((value) => value !== "").join("|"),
  };
}
