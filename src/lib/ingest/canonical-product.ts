/**
 * REEA-168 — deterministic canonical product key per the REEA-167 spec §1.
 *
 * The key is an ordered tuple brand | model_line | storage | color |
 * condition_grade, computed AT QUERY TIME from the live retailer titles the
 * adapters return. The old "no bundled catalog, no stored identities, no
 * alias table" policy is retired (Recovery Plan §3.3): the catalog stores
 * GTIN/MPN/model/part-number identities and decided aliases, and the matcher
 * (`src/lib/match/`) resolves them identity-first. This module stays the pure
 * title-side reader the query path needs; the vocabularies below are matching
 * rules (which token plays which role), not product rows, and every field
 * value comes from the fetched title.
 *
 * Rules implemented, in spec order:
 *  1. lowercase / trim / collapse whitespace; commas, hyphens, en/em-dashes
 *     and quote marks between attribute tokens act as spaces
 *     ("256 GB" ≡ "256GB" ≡ "256-gb"; `6.9"` ≡ "6.9 inch");
 *  2. brand = first known-brand token (fallback: first token); model_line =
 *     contiguous model-line tokens after the brand — size suffixes that define
 *     the line are kept; storage = first `<digits> gb|tb` NOT qualified as
 *     RAM; color = color-vocabulary match, multi-word official names collapse
 *     to the base color; condition_grade from the grade vocabulary plus an
 *     optional grade letter ("Renewed Grade B" → renewed-grade-b), absent →
 *     `new` — grade letters are significant;
 *  3. RAM/CPU/display restatements, device-type nouns, connectivity suffixes
 *     and marketing suffixes are ignored;
 *  4. fields join with `|`; partial-match equality lives in compatibleFields:
 *     every field that is non-empty on BOTH sides must be equal, so a subset
 *     key (missing color/storage) joins the matching full group instead of
 *     splitting it, while different storage/color/grade never do. The model
 *     line agrees under head containment too (REEA-280): a short family
 *     spelling covers the retailer-tailed long spelling of the same line.
 */

import {
  foldArabicForMatch,
  isAccessoryTitle,
  normalizeArabicText,
  normalizedTitle,
} from "@/lib/relevance";
// REEA-1589 — the consumable class table is owned by the scope gate; the
// grocery/pharmacy merge rule reads the SAME definition instead of a second
// list of aisle words.
import { titleProductClasses } from "@/lib/scope-gate";

export interface CanonicalFields {
  brand: string;
  modelLine: string;
  /** REEA-1162 — the console/platform the SKU is sold for (`ps5`, `ps4`, …),
   *  extracted separately from the model line. Retailers disagree on where
   *  they spell it ("Sony PS5 DualSense Wireless Controller" vs "Sony
   *  DualSense PS5 Controller"); leaving it in the model line at whatever
   *  position the retailer chose forked one controller into several cards.
   *  As its own field the partial-match rule still folds a spelling that omits
   *  it, while two DIFFERENT platforms ("EA FC 27 PS5" vs "EA FC 27 PS4")
   *  never blend. Empty when the title names no platform. */
  platform: string;
  storage: string;
  color: string;
  /** Always present: absent grade means `new` (spec §1 step 2). */
  grade: string;
  /**
   * REEA-1642 — the manufacturer model number a retailer prints in its own
   * title ("RS80F64GDTKW", "WH1000XM5", "UA75U8000FUXZN"). Every adapter in
   * the live feed returns titles only (offer-schema carries no GTIN/EAN), so
   * this is the ticket's "normalized model number extracted from the retailer
   * title" path. It is IDENTITY evidence: two spellings that agree on it are
   * one SKU even when the surrounding prose differs ("SBS 650L 23 C.F" vs
   * "Side By Side 650L, 23 CFT"). Empty when the title names no code.
   * Deliberately NOT part of `canonicalKey`: adding it there would re-mint
   * every slug and break live PDP links, so the slot feeds the merge gate only.
   */
  modelNumber: string;
  /**
   * REEA-1642 — the capacity/volume a title states for an appliance or pack
   * ("650l", "23cft", "5kg", "1.5ton"), normalized to one unit spelling. It
   * is the appliance analogue of `storage`: a model number alone cannot tell
   * a 5 kg washing machine from its 7 kg sibling, so when two titles both
   * state a capacity the model-number merge requires them to agree. Empty
   * when the title states none (a missing field never blocks a merge).
   */
  capacity: string;
}

/* Matching vocabularies — roles for tokens, not catalog rows. */

const BRANDS = new Set([
  "samsung", "apple", "xiaomi", "huawei", "google", "oppo", "vivo", "honor",
  "oneplus", "nothing", "sony", "bose", "lg", "asus", "lenovo", "dell", "hp",
  "microsoft", "keychron", "anker", "jbl", "beats", "nokia", "motorola",
  "realme", "tecno", "infinix", "philips", "hisense", "tcl", "sharp",
  // REEA-1817 — the two-word lockup "Black+Decker" / "Black & Decker" is ONE
  // brand token (joined by the tokenizer), not the colour "black" followed by
  // a model word. Without it the field scan stopped at the colour and left
  // brand/modelLine empty, so the AF3500 air fryer merged with any title that
  // carried an empty tuple — live `/results?q=air fryer`: the card resolved to
  // `maggi-air-fryer-hot-buffalo-mix` and carried the Sultan Center seasoning
  // offer at KD 0.450.
  "blackdecker",
  // REEA-1784 — appliance/grocery brands the live Kuwait shelf carries. An
  // unrecognized brand word stays inside the model line, so the same SKU at
  // two retailers forked on the brand spelling, and an unbranded title could
  // merge with any other empty-identity title (golden g0078/g0100/g0104/g0114).
  "toshiba", "zte", "midea", "wansa", "kenwood", "panasonic",
  "govee", "eufy", "daewoo", "hitachi", "delonghi", "braun", "tefal",
  "electrolux", "canon", "epson", "beurer", "waterpik", "orca",
  // REEA-1898 — the fragrance houses. A perfume has no model code; its brand
  // is the blocking key, and without these the brand field was empty so the
  // same Dior Sauvage at two stores never met.
  "dior", "chanel", "guerlain", "lancome", "yves saint laurent", "ysl",
  "tom ford", "versace", "armani", "hugo boss", "calvin klein", "creed",
  "byredo", "kayali", "lattafa", "rasasi", "ajmal", "swiss arabian",
  "arabian oud", "montblanc", "burberry", "givenchy", "hermes", "prada",
  "valentino", "dolce gabbana", "paco rabanne", "carolina herrera",
  "jean paul gaultier", "mugler", "narciso rodriguez", "chloe", "kenzo",
  "elie saab", "armaf", "al haramain", "paris corner", "ard al zaafaran",
  "afnan", "fragrance world", "maison margiela", "diptyque", "jo malone",
]);

/**
 * REEA-1784 — is a source-provided brand in the matching vocabulary? Used by
 * the matcher's review queue: an unknown device brand is a decision a human
 * should see, because a wrong brand line is a wrong product. Grocery/pharmacy
 * brands stay out of the vocabulary on purpose (there are hundreds of them and
 * the consumable rule keys on the first identity token, not on this list), so
 * callers ask this only for device titles.
 */
/** True when a token is a colour name the tuple recognizes. Callers that ask
 *  "does this title name anything beyond a brand and a colour?" need the same
 *  vocabulary the tuple uses, not a second list. */
export function isColourToken(token: string): boolean {
  return COLORS.has(token);
}

export function isKnownBrand(name: string): boolean {
  const normalized = name
    .toLowerCase()
    .replace(/&/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (normalized === "") return false;
  if (BRANDS.has(normalized.replace(/\s+/g, ""))) return true;
  return normalized.split(" ").some((word) => BRANDS.has(word));
}

/** Spec §1 color vocabulary — exact words, casing/space noise already gone.
 *  REEA-280 extends the set with the official names retailers spell after the
 *  line tokens ("Plum"); they close the colour field instead of riding on the
 *  model line and splitting one SKU across its own colours. */
const COLORS = new Set([
  "silver", "black", "white", "blue", "green", "gray", "grey", "gold", "red",
  "violet", "beige", "orange", "purple", "pink", "plum",
  // REEA-1109 — the same role for appliance/gaming official colour names the
  // live W48 panel carries: a Dyson HD16 "Apricot Topaz"/"Amber Silk" and a
  // PS5 DualSense "Chroma Teal"/"Chroma Pearl" are one model in another
  // colour. An unrecognized colour word used to ride in the MODEL LINE and
  // fork one SKU into a separate single-retailer card per colour (live
  // 9c66a12: four Dyson HD16 cards and zero comparison depth). Colour is not
  // identity (REEA-254 merges on model+storage), so recognizing it here is
  // what lets the merge pass fold the colours inside one card.
  "teal", "amber", "apricot", "pearl",
  // REEA-1140 — official colour names that also stand alone (no modifier):
  // a "… Lavender" or "… Graphite" spelling is a colourway of the same SKU and
  // must not fork into its own card. They stay out of COLOR_PREFIXES because
  // they are base colours, not modifiers of another colour word.
  "lavender", "graphite", "obsidian", "sage", "coral", "mint", "sand",
  // REEA-1162 — DualSense official colourways QA sampled live that were
  // still forking their own card: "… Controller Emerald (Pre-Order)" and
  // "Chroma Indigo" (the modifier pair kept "chroma" in the model line when
  // the base word was unknown). They are base colours, not modifiers.
  "emerald", "indigo",
  // REEA-1930 — the Arabic colour vocabulary folds onto base colours
  // ("أصفر" → yellow, "بني" → brown); an unrecognized base colour forks one
  // product into a row per colour.
  "yellow", "brown",
]);

/** Modifier words that open a two-word official colour name (§1 step 2):
 *  "cobalt violet" → violet, "titanium black" → black. The base colour itself
 *  is matched through COLORS; a known base followed by a modifier ("silver
 *  shadow") needs no prefix entry — the scan closes the colour on "silver" and
 *  ignores the trailing word after the stop. */
const COLOR_PREFIXES = new Set([
  "cobalt", "titanium", "phantom", "cosmic", "midnight", "starlight", "jet",
  "sky", "ice", "desert", "mist", "frost", "lava", "solar", "aurora",
  // REEA-280: Bose's official QC II names ("Eclipse Grey", "Twilight Blue")
  // arrive as modifier + base; they close the colour exactly like the
  // existing prefix pairs, not as extra model-line words.
  "eclipse", "twilight",
  // REEA-486: Apple-style "Deep Blue"/"Deep Purple" — same modifier + base
  // pair; the modifier must not fork the short spelling into a second card.
  "deep",
  // REEA-1109 — appliance/gaming official names arrive as modifier + base
  // exactly like the entries above ("Chroma Teal" → teal, "Galactic Purple"
  // → purple, "Ceramic Pink" → pink). Without the modifier entry the pair
  // stays in the model line and the same DualSense/Dyson SKU forks per colour
  // (live 9c66a12: three PS5 controller cards, none comparison-ready).
  "chroma", "galactic", "ceramic",
  // REEA-1140 — "Alpine Green" (Eureka's DualSense spelling) is the same
  // modifier + base pair: "alpine" stayed in the model line and forked one
  // controller into a standalone single-retailer card in every collection.
  // The rest are the same official-name class retailers spell live
  // ("Sierra Blue", "Graphite Black", "Storm Blue"); keeping the vocabulary
  // current fixes the class instead of the one reported instance.
  "alpine", "sierra", "ultramarine", "seafoam",
  "storm", "ocean", "forest",
  // REEA-1162 — the remaining DualSense official-name modifiers the live
  // shelf carried ("Volcanic Red", "Flare Orange", "Techno Red", "Nova Pink",
  // "Sterling Silver"). Same modifier + base class as the entries above: an
  // unrecognized modifier rode in the model line and forked the controller
  // into a standalone single-retailer card. "nova"/"sterling" only collapse
  // when a known base colour follows, so a model word ("Nova 5T") is safe.
  "volcanic", "flare", "techno", "nova", "sterling",
  // REEA-1162 — the live ps5 shelf also carried a "… Controller PS5 - Remix
  // Green" colourway. Same modifier + base class; "remix" only collapses when
  // a known base colour follows, so a "Remix" model word is safe.
  "remix",
]);

const GRADE_WORDS = new Set(["new", "renewed", "refurbished", "opened", "preowned", "used"]);
const GRADE_LETTERS = new Set(["a", "b", "c", "d"]);

/** REEA-1162 — platform/console names. These are IDENTITY when they
 *  discriminate a SKU ("EA FC 27 PS5" ≠ "EA FC 27 PS4"), but the position
 *  inside the title is retailer chrome: "Sony PS5 DualSense Wireless
 *  Controller", "Sony DualSense PS5 Controller" and "Sony PlayStation 5
 *  DualSense Wireless Controller" are one controller. The head-position
 *  shelf-code skip already dropped a leading `ps5`; the same token mid-title
 *  stayed in the model line and forked the merged card (live QA: the base
 *  card present only 3/6 collections, colourways rendered as their own
 *  cards). Extracting the platform into its own field makes the token
 *  position-independent without inventing identity: the partial-match rule
 *  folds a spelling that omits it, and two different platforms never merge. */
const PLATFORM_TOKENS = new Set([
  "ps3", "ps4", "ps5",
  "playstation", "playstation3", "playstation4", "playstation5",
  "xbox", "xboxone",
]);

/** The platform role for a token, canonicalised so `ps5` and `playstation5`
 *  agree (the tokenizer joins "PlayStation 5" → `playstation5`). Empty when
 *  the token is not a platform name. */
function platformOfToken(token: string): string {
  if (!PLATFORM_TOKENS.has(token)) return "";
  if (token === "playstation") return "playstation";
  if (token.startsWith("playstation")) return `ps${token.slice("playstation".length)}`;
  return token;
}

/** The platform a raw title names. A bare "PlayStation"/"Xbox" is the weak
 *  form of the role ("PlayStation (PS5)" arrives as two tokens); a numbered
 *  console token is the specific one and wins, so the same console spelled
 *  either way lands on the same platform value. Deterministic: first specific
 *  token in title order, else the first weak one. */
function platformOfTokens(tokens: readonly string[]): string {
  let weak = "";
  for (const token of tokens) {
    const platform = platformOfToken(token);
    if (!platform) continue;
    if (platform !== "playstation" && platform !== "xbox") return platform;
    if (!weak) weak = platform;
  }
  return weak;
}

/** Ignored tokens (§1 step 3): device-type nouns, connectivity suffixes,
 *  spec restatements, marketing tails. Accessory nouns (case / cover /
 *  charger …) deliberately STAY in the model line — they identify a
 *  different product for the same device, so a case must not fold into the
 *  phone's own offer list (REEA-169 finding 1). */
const NOISE = new Set([
  "phone", "smartphone", "mobile", "tablet", "laptop", "notebook", "monitor",
  "keyboard", "mouse", "headphones", "headphone", "headset", "earbuds",
  "speaker", "tv",
  // REEA-1207 — a console/system class word is the product class, not an
  // identity: "Nintendo Switch 2 Console - Black" and "Nintendo Switch 2"
  // are the same shelf item at two retailers.
  "console", "system",
  // REEA-1207 — pharmacy shelf descriptors: the same pack at two pharmacies is
  // spelled "Panadol Extra Pain Relief Tablets 24tablets" / "Panadol Extra
  // Optizorb Tablets 24's". These words are the product class and the
  // formulation, never the identity; the pack count rides as a variation.
  "pain", "relief", "tablets", "tablet", "caplets", "caplet", "capsules",
  "capsule", "softgels", "softgel", "suspension", "liquid", "elixir", "syrup",
  "optizorb", "pack",
  // REEA-1207 — "i.d." is a spelling variant, not identity: the Airwrap
  // spells its own name differently across lanes ("Airwrap i.d. Multi-styler"
  // vs "Airwrap Multi Styler"). Edition words stay in the line: REEA-1162
  // pins that a themed DualSense edition is a different card.
  "id", "i.d", "i.d.",
  // REEA-1207 — styler/dryer function words are the product class, not the
  // identity: the same Airwrap is described with different function lists by
  // two lanes.
  "straight", "wavy", "dryer",
  "5g", "4g", "3g", "lte", "gprs", "wifi", "wi", "fi", "esim", "sim",
  "snapdragon", "elite", "exynos", "dimensity", "helios", "octa", "core",
  "with", "pen", "global", "version", "unlocked", "ram", "memory", "mem",
  "inch", "inches",
  // REEA-254: Jarir-style tail clauses ("with Face ID | Tax Paid | 2 Years
  // Official Warranty") restate warranty/setup marketing, never a product
  // attribute — same role as the spec restatements above.
  "face", "id", "tax", "paid", "warranty", "years", "official",
  // REEA-280: Apple-store-style tails ("Apple Intelligence") join the same
  // marketing class — the chip/features restatements above. They ride AFTER
  // the model line and split one SKU into two cards when a retailer omits
  // them and the Apple-store listing carries them.
  "intelligence",
  // REEA-310: keyboard descriptor words ("RGB Wired Gaming Mechanical
  // Optical") restate the same hardware across retailer spellings; the
  // colour outside them is what makes one SKU distinct. Same role as the
  // spec restatements above.
  "gaming", "wired", "rgb", "mechanical", "optical",
  // REEA-280: the same class on earbud/TV listings — "Noise Cancelling
  // Microphone, Bluetooth, USB (Charging), Built-in Microphone" restates
  // the connectivity the model line already implies, and a retailer that
  // omits the tail must not fork the short spelling into a second card.
  // "in" rides with the join-word class ("Built-in" splits to "built in").
  "wireless", "bluetooth", "microphone", "noise", "cancelling", "usb",
  "built", "smart", "ai", "vision", "in", "cellular",
  // REEA-316: the Jarir-style spec tail on peripheral listings — "Mechanical
  // Switch Gaming Keyboard, Bluetooth/Wireless (2.4 GHz RF)/Wired, for
  // Laptop/Desktop Computer/CPU Windows 10 or Later" — is one long
  // connectivity/use-case restatement of the same device. Every word of it
  // rides in the class above: the switch type, the radio bands, the join
  // words, and the host-device nouns the keyboard merely plugs into. A
  // retailer that writes the tail must not fork the short spelling into a
  // second card. Digit-tailed spellings ("windows10") reach the field scan
  // through the join pass; noised() below reads them back to their word.
  "switch", "ghz", "rf", "for", "or", "later", "cpu", "desktop", "computer",
  "windows",
  // REEA-254's brand-restatement rule applied to sub-brand markers: "ROG"
  // restates the ASUS gaming brand line the brand field already carries —
  // exactly like the repeated brand word inside one title — while retailers
  // disagree on whether they spell it out at all ("Asus Strix Scope II X …"
  // vs "ASUS ROG STRIX SCOPE II X …"). One SKU must not fork on that.
  // Line-defining series words (TUF, VivoBook, …) are NOT in this class —
  // they stay visible in the model line.
  "rog",
  // REEA-486: region/version qualifiers — the same listing-chrome class as
  // "global"/"version"/"unlocked". A tail like "Japanese Version (eSIM)"
  // restates the line the head already carries; the short spelling must
  // cover it while the qualifier survives INSIDE the merged card as the
  // offer's own label (see listingLabel). Latin and Arabic spellings of one
  // device read through the same fold (noised()).
  "japanese", "american", "chinese", "korean", "european", "british",
  "edition", "intl",
  "نسخة", "اصدار", "ياباني", "يابانية", "امريكي", "امريكية", "صيني",
  "صينية", "كوري", "كورية",
  // REEA-1109 — appliance descriptors and connector spec restatements. The
  // live W48 panel carried "Dyson Supersonic Nural Hair Dryer HD16" beside
  // "Dyson Supersonic Nural HD16" (same SKU, four colour cards) and "JBL
  // Tune 500 On-Ear Headphones, … 3.5 mm Connector, In-line Microphone"
  // beside "JBL Tune 500 On Ear Headphones" (same SKU at Jarir + Danube).
  // The words below restate the device class / the plug, never the identity,
  // exactly like the device-type nouns and connectivity suffixes above; the
  // model code before them still discriminates (V8 Absolute ≠ V8 Origin).
  "hair", "dryer", "vacuum", "cleaner", "cordless",
  "mm", "connector", "line", "on", "ear",
  // REEA-1784 — the golden set's model-line tails. A retailer appends the
  // chip/OS/storage restatement ("M5 Chip", "256GB Storage", "16GB RAM,
  // 512GB SSD", "iPadOS 26") or a pack count ("1 pc") after the head model
  // line; the other retailer omits it. These are attribute restatements, not
  // identity, so the short spelling must cover the tail (golden g0152/g0162/
  // g0206/g0211). "life" is the Anker sub-brand marker ("Soundcore Life Q30"
  // vs "Soundcore Q30" — one SKU, g0193).
  "chip", "storage", "ssd", "hdd", "pc", "pcs", "html", "htm", "php",
  "ipados", "glass", "standard", "life",
]);

/** Qualifier words that fold out of the identity tuple yet stay visible as
 *  the offer label inside the merged card (REA-486 AC-6): they carry no
 *  identity — the model line above them decides the card — but they tell the
 *  shopper WHICH listing of that line a row is ("Japanese Version", "eSIM").
 *  Marketing noise ("with Face ID", "Tax Paid") is NOT in this set; it rides
 *  off with the rest of the restatements. Keys are stored in the folded
 *  Arabic form normalizeArabicText produces. */
const LABEL_QUALIFIERS: ReadonlySet<string> = new Set([
  "japanese", "american", "chinese", "korean", "european", "british",
  "edition", "version", "intl", "international", "esim", "sim",
  "نسخة", "اصدار", "ياباني", "يابانية",
]);

/** NOISE membership that reads back joined word+digit tokens: the tokenizer
 *  glues a trailing figure onto its word ("Windows 10" → `windows10`), so a
 *  restatement word stays recognized after the join pass. Plain model codes
 *  keep discriminating — `air11` is not noise because "air" is not either.
 *  REEA-486: Arabic-script tokens are looked up through the same fold the
 *  Arabic matching paths use (normalizeArabicText + a leading "ال" strip), so
 *  a qualifier spelled with or without the article/hamza variants lands on
 *  the same recognition the Latin spelling gets — the Arabic card mirrors the
 *  Latin structure exactly. */
function arabicNoise(token: string): boolean {
  if (!/[\u0600-\u06FF]/.test(token)) return false;
  const folded = normalizeArabicText(token);
  if (NOISE.has(folded)) return true;
  const stripped = folded.replace(/^ال/, "");
  return stripped.length >= 3 && NOISE.has(stripped);
}

/** REEA-1930 — qualifiers that fork one console across its own cards. The
 *  same PS5 is sold as a "Middle East Version", an "R2 European Version", an
 *  "Arabic Edition" and a "Blu-ray Edition": those words name the market or
 *  the channel, not a different console, exactly like the spec tails above.
 *  The console's MEDIUM stays (Disc vs Digital) — it is the sellable form and
 *  is read as the `form` axis. */
const MODEL_LINE_CHROME = new Set([
  "middle", "east", "arabic", "european", "international", "regional",
  "imported",
  "amd", "ryzen", "zen", "intel", "graphics", "macos", "nvidia", "geforce",
  "rtx", "gtx", "ddr", "nvme", "gpu", "chipset", "processor", "chassis",
]);

/** A region code ("R2") is chrome only when the title also names a market or
 *  a version ("… - R2 European Version"); "R1"/"R2" is a model suffix as
 *  often as a region ("Rare Brand Budget Phone R1"), and dropping it there
 *  folds four different phones into one model line. */
const REGION_CODE_RE = /^r[1-4]$/;
const REGION_QUALIFIER_RE = /\bversion\b|\bedition\b|\beuropean\b|\bregion(?:al)?\b|\bmiddle\s+east\b/i;

/** A stable spelling of a model line. "Disk" and "Blu-ray" are the Disc
 *  console, and market/spec chrome is dropped; word order is left alone so
 *  the stored `model_head` keeps the retailer's own first word (the family
 *  key sorts the tokens instead, see `familyKeyOf`). */
function canonicalModelLine(line: readonly string[], regionQualified: boolean): string[] {
  const tokens: string[] = [];
  let bluray = false;
  for (const token of line) {
    if (token === "blu" || token === "ray") {
      bluray = true;
      continue;
    }
    if (REGION_CODE_RE.test(token)) {
      // The region code rides the market qualifier: drop it with the
      // qualifier, keep it when the title names no region at all.
      if (!regionQualified) tokens.push(token);
      continue;
    }
    // The tokenizer glues a figure onto its word ("Zen 2" → "zen2"), so the
    // chrome vocabulary reads the word back the same way NOISE does.
    if (MODEL_LINE_CHROME.has(token) || MODEL_LINE_CHROME.has(token.replace(/\d+$/, ""))) continue;
    tokens.push(token === "disk" ? "disc" : token);
  }
  if (bluray && !tokens.includes("disc")) tokens.push("disc");
  return tokens;
}

function noised(token: string): boolean {
  return (
    NOISE.has(token) ||
    (/^\p{L}+\d+$/u.test(token) && NOISE.has(token.replace(/\d+$/g, ""))) ||
    // A pack count glued to its class word ("24tablets") restates the same
    // variation the bare number would; drop it so two pharmacies' spellings of
    // one pack meet on the same model line.
    (/^\d+\p{L}+$/u.test(token) && NOISE.has(token.replace(/^\d+/g, ""))) ||
    arabicNoise(token)
  );
}

const STORAGE_RE = /^(\d+(?:\.\d+)?)(gb|tb)$/;
/** "12gbram" (merged in the join pass) is RAM restated, never storage. */
const RAM_QUANTITY_RE = /^\d+(?:g|gb|t|tb)ram$/i;

/** Arabic storage units, joined onto the quantity in the join pass so an
 *  Arabic-script capacity keeps the same normalized value as the Latin one
 *  (REEA-205: "256 جيجابايت" ≡ "256GB", so 256 vs 512 still discriminates). */
const AR_UNITS = new Map([
  ["جيجابايت", "gb"], ["جيجا", "gb"], ["جب", "gb"],
  ["تيرابايت", "tb"], ["تيرا", "tb"],
]);

/** RAM/memory restatements in either script — same role as the NOISE words. */
const RAM_WORDS = new Set(["ram", "memory", "mem", "رام", "ذاكرة"]);

/** REEA-1784 — appliance/pack capacity units. The tokenizer joins them onto
 *  their quantity exactly like storage units, so "20 L", "20l" and
 *  "20 litre" reach the same capacity slot instead of leaving a stray "l" or
 *  "litres" token in the model line (golden g0171/g0227: the same oil and the
 *  same microwave forked on the unit spelling). */
const CAPACITY_UNITS = new Map([
  ["l", "l"], ["litre", "l"], ["litres", "l"], ["liter", "l"], ["liters", "l"],
  ["ltr", "l"], ["ltrs", "l"], ["ml", "ml"], ["kg", "kg"], ["kgs", "kg"],
  ["cft", "cft"], ["btu", "btu"], ["ton", "ton"], ["tons", "ton"],
  // REEA-1890 — fan airflow: 262 CFM is not the 318 CFM sibling.
  ["cfm", "cfm"],
]);

/** A joined capacity token, carried by the capacity slot and never identity. */
const CAPACITY_TOKEN_RE = /^\d+(?:\.\d+)?(?:l|ml|kg|cft|btu|ton|cfm)$/;

/** Numeric size of a storage token, so the largest stated figure wins. */
function storageAmount(token: string): number {
  const match = /^(\d+(?:\.\d+)?)(gb|tb)$/.exec(token);
  if (!match) return 0;
  return Number(match[1]) * (match[2] === "tb" ? 1024 : 1);
}

/**
 * Normalise + tokenize: casing/whitespace collapsed, commas/hyphens/dashes
 * and quote marks become spaces, then a small join pass reassembles split
 * attribute tokens ("256 gb" → "256gb", "fold 7" → "fold7", "grade b" stays
 * adjacent).
 */
export function canonicalTokens(title: string): string[] {
  const raw = title
    .toLowerCase()
    // REEA-1784 — a listing title copied from a product URL carries its file
    // extension ("… soundbar black.html"). Left as text it becomes a model-line
    // token and forks the same SKU (golden g0163).
    .replace(/\.(?:html?|php|aspx?)\b/g, " ")
    .replace(/open[\s-]+box/g, "open-box")
    // REEA-310: annotation parentheses drop WITH contents — switch/layout
    // notes ("(ROG RX Red Switch)", "(Arabic Layout)") are listing chrome,
    // not product identity, and one SKU must not fork on whether a retailer
    // carries them. Colour words outside the parens survive. Brackets that
    // carry a quantity keep the REEA-254 bracket-as-space behaviour — a
    // capacity inside brackets ("(256 GB)") is an attribute restatement, not
    // chrome, and stays visible to the field scan. Stray paren characters
    // fall through to the separator class below either way.
    .replace(/\((?![^()]*\d)[^()]*\)/g, " ")
    // REEA-254: parentheses and pipes are separators too. Jarir-style titles
    // write the capacity inside brackets ("iPhone 17 Pro (256 GB)") and tail
    // marketing clauses with pipes; left as text they poison the model line
    // (`iphone17 pro (256` ≠ `iphone17 pro`) and one SKU forks into several
    // cards. As spaces they normalize exactly like the retailer's own
    // short spelling.
    // REEA-1817 — "&" is a separator like the other lockup punctuation, so
    // "Black & Decker" reaches the brand join pass below.
    .replace(/[,;:()|/+\-‒–—&]/g, " ")
    // REEA-205: quote-family marks fold to separators too — the inch sign
    // arrives as `"`/″/” depending on the retailer's feed encoding, and a
    // trailing quote after a size figure must tokenize exactly like the
    // spelled form (`6.9"` ≡ `6.9 inch`), not ride inside the number token.
    .replace(/["“″”"'‘]/g, " ")
    // REEA-1930 — a trademark mark is decoration, not part of the model code:
    // "PS5®" must reach the same platform token as "PS5", not ride in the
    // model line as its own word.
    .replace(/[®™©]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const base = raw.split(" ").filter(Boolean);
  // REEA-1817 — re-join the multi-word brand lockup the separator pass just
  // split ("black + decker" / "black & decker" → one brand token). The join
  // must happen BEFORE the field scan: "black" alone is a colour, so the old
  // scan stopped there and dropped "decker AF3500 Air Fryer" from the tuple.
  for (let i = 0; i + 1 < base.length; i += 1) {
    if (base[i] === "black" && base[i + 1] === "decker") {
      base.splice(i, 2, "blackdecker");
    }
  }

  const out: string[] = [];
  /** True when the token at j is a storage/RAM qualifier — a quantity that
   *  carries its own unit must be joined by the number pass, not swallowed
   *  by the preceding word ("ماكس 256 جيجابايت" keeps storage visible). */
  const qualifierAt = (j: number): boolean => {
    const w = base[j];
    return (
      w === "gb" ||
      w === "tb" ||
      (w !== undefined && (AR_UNITS.has(w) || RAM_WORDS.has(w) || CAPACITY_UNITS.has(w)))
    );
  };
  for (let i = 0; i < base.length; i++) {
    let t = base[i];
    const next = (): string | undefined => base[i + 1];
    // numeric + unit → single token; "ram"-qualified quantities stay marked.
    if (/^\d+(?:\.\d+)?$/.test(t)) {
      const n = next();
      const unit = n === "gb" || n === "tb" ? n : (AR_UNITS.get(n ?? "") ?? CAPACITY_UNITS.get(n ?? ""));
      if (unit) {
        const third = base[i + 2];
        const rammed = third !== undefined && RAM_WORDS.has(third);
        t = `${t}${unit}${rammed ? "ram" : ""}`;
        i += rammed ? 2 : 1;
      } else if (n !== undefined && RAM_WORDS.has(n)) {
        t = `${t}gbram`;
        i += 1;
      } else {
        // A bare number before a word ("fold 7") extends the word instead —
        // merge at the word side; standalone numbers are skipped later.
        out.push(t);
        continue;
      }
    }
    // word + number merge for model codes written apart ("fold 7" → "fold7"),
    // unless the word itself is ignored noise ("snapdragon 8" is dropped) or
    // the number carries its own unit/RAM qualifier right after it.
    // REEA-205: any-script word — Arabic model lines keep their generation
    // number too ("آيفون 17" → "آيفون17"), matching what Latin titles get.
    if (
      /^[\p{L}]+$/u.test(t) &&
      !NOISE.has(t) &&
      !COLORS.has(t) &&
      /^\d{1,4}$/.test(base[i + 1] ?? "") &&
      !qualifierAt(i + 2)
    ) {
      const joined = base[i + 1];
      t = `${t}${joined}`;
      i += 1;
    }
    // Two-word official colour names collapse to the base colour: an unknown
    // modifier before a known colour ("cobalt violet" → violet) becomes that
    // colour; before another unknown word the pair keeps its first token
    // verbatim (§1: unknown colour token kept as one token). Known-base-first
    // names ("silver shadow") need no pass here — the scan closes the colour
    // on the known word and ignores what follows the stop.
    if (!COLORS.has(t) && COLOR_PREFIXES.has(t) && /^[a-z]+$/.test(base[i + 1] ?? "")) {
      if (COLORS.has(base[i + 1])) t = base[i + 1];
      i += 1;
    }
    out.push(t);
  }
  return out;
}

/** REEA-310 step 5 — a retailer shelf code glued right after the leading
 *  brand token(s) ("ASUS XA14 ROG STRIX …") restates the retailer's own
 *  prefix, not the product line. Generation parts keep their shape: `ii`
 *  and `x` carry no digits, `96` carries no letters. */
const SHELF_CODE_RE = /^[a-z]{1,3}[0-9]{1,3}$/;

/** REEA-310 step 7 — a one-letter switch suffix riding right after a
 *  numeral/Roman-numeral generation part restates that part
 *  ("Scope II RX" ≡ "Scope II X"). Position-scoped: applied once per pair,
 *  never chained. */
const SUFFIX_RE = /^r([a-z])$/;
const ORDINAL_RE = /^(?:\d+(?:\.\d+)?|[ivxlcdm]+)$/;

/** Run steps 5 and 7 over the token stream, before the field scan. */
function identityTokens(tokens: string[]): string[] {
  const out: string[] = [];
  // Shelf codes only inside the leading brand block at the head of the title.
  let i = 0;
  while (i < tokens.length && BRANDS.has(tokens[i])) out.push(tokens[i++]);
  while (i < tokens.length && SHELF_CODE_RE.test(tokens[i])) i++;
  for (; i < tokens.length; i++) out.push(tokens[i]);
  // Switch-suffix collapse, position-scoped.
  for (let j = 0; j + 1 < out.length; j++) {
    if (!ORDINAL_RE.test(out[j])) continue;
    const m = SUFFIX_RE.exec(out[j + 1]);
    if (m) {
      out[j + 1] = m[1];
      j++; // pair resolved — the next ordinal starts fresh
    }
  }
  return out;
}

/** Compute the spec §1 tuple from any live title (or slug-decoded query). */
/**
 * REEA-1207 — identity words that may legitimately follow a model code and
 * still name a different product tier ("17 Pro" vs "17 Pro Max"). Anything
 * else after the code is listing chrome and must not fork the identity.
 */
const MODEL_IDENTITY_SUFFIX = new Set([
  "pro", "max", "plus", "ultra", "air", "mini", "lite", "se", "fe", "neo",
  "prime", "edge", "xl", "xs", "fold", "flip", "note", "tab", "detect", "open",
]);

/* ---------------------------------------------------------------------------
 * REEA-1642 — cross-retailer identity on the model number.
 *
 * The tuple above has no slot for the manufacturer model number, so a retailer
 * that spells the same fridge as "SBS 650L 23 C.F RS80F64GDTKW Inox" and
 * another that spells it "Side By Side 650L, 23 CFT, Inox - RS80F64GDTKW"
 * forks at the first non-matching model-line token (`sbs` vs `side`) and the
 * comparison is lost even though BOTH lanes answered. The two slots below are
 * read from the fetched titles only — no GTIN/EAN exists in the live offer
 * schema and nothing is bundled.
 * ------------------------------------------------------------------------- */

/** A model number is a code, not a family spelling: at least two SEPARATE
 *  digit runs ("rs80f64gdtkw", "wh1000xm5", "ua75u8000fuxzn"). A single run is
 *  a generation suffix ("iphone17", "fold7", "sbs650") — a family name that
 *  must not decide identity, or iPhone 17 Pro would fold into Pro Max. */
function digitRunCount(token: string): number {
  return (token.match(/\d+/g) ?? []).length;
}

function isModelNumberToken(token: string): boolean {
  if (token.length < 6) return false;
  if (!/^[a-z0-9]+$/.test(token)) return false;
  if (!/[a-z]/.test(token) || !/\d/.test(token)) return false;
  // REEA-1817 — a real manufacturer code can carry ONE digit run when it is a
  // short letter prefix plus a long figure ("AF3500", "BHR8434EU" already has
  // two). The old two-run rule left the Black+Decker AF3500 model number
  // empty, so two Black+Decker air fryers could only be told apart by prose.
  // A generation suffix ("iphone17", "fold7") stays out: its figure is short
  // and its prefix is a word, not a shelf prefix.
  // REEA-1784 — two more single-run shapes are codes, not family spellings:
  //  - letters + digits + trailing letters ("DVB4425GL" — a router model the
  //    golden set pairs on, g0219);
  //  - an Apple-style part number ("MDWL4AB", "MW1H3AB") — letters, a short
  //    figure, letters.
  // A family+year suffix ("air2025") or a family+capacity ("sbs650") keeps a
  // 3+ letter word prefix and no trailing letters, so it stays out and cannot
  // decide identity against the other retailer's real code (g0206).
  const singleRunCode =
    digitRunCount(token) === 1 &&
    (/^[a-z]{1,2}\d{3,}$/.test(token) ||
      /^[a-z]{2,5}\d{1,4}[a-z]{1,3}$/.test(token));
  if (digitRunCount(token) < 2 && !singleRunCode) return false;
  // Capacity/quantity tokens are attributes, already carried by their own
  // slots; they are never the model code.
  if (STORAGE_RE.test(token) || RAM_QUANTITY_RE.test(token)) return false;
  // A memory/storage configuration ("2x16gb", "4x8gb") is a figure, not a
  // manufacturer code: two different kits share it, so it must not decide
  // identity on its own.
  if (/^\d+x\d+(?:gb|tb|mb)$/.test(token)) return false;
  if (noised(token) || COLORS.has(token)) return false;
  return true;
}

/**
 * The model number a title prints, normalized. The LONGEST code-shaped token
 * wins (a title can carry a shelf prefix like "SBS650" beside the real code);
 * ties break on the later position, because retailers print the SKU last.
 * Deterministic on the fetched title, like every other field here.
 */
function modelNumberOf(title: string): string {
  const tokens = canonicalTokens(title);
  let best = "";
  for (const token of tokens) {
    if (!isModelNumberToken(token)) continue;
    if (token.length >= best.length) best = token;
  }
  return best;
}

/** Capacity unit → one canonical spelling, so "650 L", "650l" and "650 litre"
 *  agree while 5 kg and 7 kg never do. Only appliance/pack capacities are
 *  read here; GB/TB storage already has its own slot. */
const CAPACITY_RE =
  /(\d+(?:\.\d+)?)\s*(c\.?\s*f\.?\s*t?\.?|cu\.?\s*ft\.?|cfm|litres?|liters?|ltrs?|لتر|ليتر|l|kgs?|كيلوغرام|كجم|كغ|كيلو|ml|ملل|مل|metres?|meters?|meter|metre|m|btu|وحدة|وحده|tons?|ton|طن|grams?|غرام|جرام)(?![a-zء-ي2²])/g;

/** REEA-1784 — a pack multiplier in front of a size ("2 x 200 ml", "3x500g",
 *  "Pack of 2 200ml"). Pack count is identity: a 200 ml jar and a 2 × 200 ml
 *  pack are two variants, never one product (board case: Nivea Soft Cream). */
const PACK_RE =
  /(?:pack\s+of\s+)?(\d{1,2})\s*[x×]\s*(\d+(?:\.\d+)?)\s*(ml|l|g|kg|cl|ملل|مل|لتر|كجم|كغ|كيلو|غرام|جرام)(?![a-zء-ي])/g;

/** A weight in grams: "567 g", "500g", "٥٠٠ غرام". At least two digits, so
 *  the network words "5G"/"4G" are not read as 5 g / 4 g. */
const GRAM_RE = /(\d{2,}(?:\.\d+)?)\s*(?:g|غرام|جرام)(?![a-zء-ي])/g;

function capacityOf(title: string): string {
  const lower = title.toLowerCase();
  // Retailers spell a decimal capacity with a space where the dot belongs
  // ("3 28 CFT", "1 5 litres"). Fold that pair before matching, so the same
  // fridge does not read as 3.28 CFT on one lane and 28 CFT on another
  // (golden g0296/g0327). A pair right after "in"/"x"/"of" is not a decimal
  // ("2 in 1 3 kg" is a 3 kg pack, not 1.3 kg), and neither is a figure glued
  // to a model token ("HM4125-B5 4L" is 4 L, not 5.4 L).
  const normalized = lower.replace(
    /(?<!in\s)(?<!x\s)(?<!of\s)(?<![a-z])(\d+)\s+(\d{1,2})\s*(cft|cfm|l|kg|ml|btu|ton|لتر|ليتر|ملل|مل|كجم|كغ|كيلو|طن|وحدة|وحده)(?![a-zء-ي])/g,
    "$1.$2 $3",
  );
  const found = new Set<string>();
  for (const match of normalized.matchAll(CAPACITY_RE)) {
    const rawUnit = match[2].replace(/[.\s]/g, "");
    const unit =
      rawUnit === "cfm" ? "cfm"
      : rawUnit.startsWith("c") && rawUnit.includes("f") ? "cft"
      : /^(?:litres?|liters?|ltrs?|l|لتر|ليتر)$/.test(rawUnit) ? "l"
      : /^(?:kgs?|كيلوغرام|كجم|كغ|كيلو)$/.test(rawUnit) ? "kg"
      : /^(?:ml|ملل|مل)$/.test(rawUnit) ? "ml"
      : /^(?:tons?|ton|طن)$/.test(rawUnit) ? "ton"
      : /^(?:btu|وحدة|وحده)$/.test(rawUnit) ? "btu"
      : /^(?:grams?|غرام|جرام)$/.test(rawUnit) ? "g"
      : /^(?:metres?|meters?|meter|metre|m)$/.test(rawUnit) ? "m"
      : rawUnit;
    found.add(`${match[1]}${unit}`);
  }
  // The pack figure is added as its own capacity spelling; two identical packs
  // agree, and a single 200 ml jar never equals a 2 × 200 ml pack.
  for (const match of lower.matchAll(PACK_RE)) {
    found.add(`${match[1]}x${match[2]}${match[3]}`);
  }
  for (const match of normalized.matchAll(GRAM_RE)) {
    found.add(`${match[1]}g`);
  }
  // Sorted join: the merge compares one normalized spelling, never the order
  // the retailer happened to print its figures in.
  return [...found].sort().join(",");
}

/**
 * REEA-1642 — do two extracted model numbers name the same SKU? Identical
 * codes always do; a retailer that drops the vendor prefix ("WH1000XM5" vs
 * "1000XM5") still names the same code, so a prefix/suffix containment of at
 * least 6 characters is accepted. Two DIFFERENT codes ("RS80F64GDTKW" vs
 * "RS80F64GDTKX", the colour suffix) are not guessed together — they stay
 * separate cards and the decision is logged (AC-6).
 *
 * REEA-1665 — a persisted identity written before a slot existed carries no
 * key for it (the last-seen store outlives deploys), so `a`/`b` can arrive
 * `undefined` even though the type says string. An absent code is "unknown",
 * not evidence: it agrees with anything. The old `a.length` read threw
 * `Cannot read properties of undefined (reading 'length')` out of the
 * seen-recently fold and rejected the whole results snapshot.
 */
export function modelNumbersAgree(a: string | undefined, b: string | undefined): boolean {
  const left = stringField(a);
  const right = stringField(b);
  if (left === "" || right === "" || left === right) return true;
  const [short, long] = left.length <= right.length ? [left, right] : [right, left];
  if (short.length < 6) return false;
  return long.startsWith(short) || long.endsWith(short);
}

/** REEA-1665 — a missing identity slot is "" (unknown), never a value. */
function stringField(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function computeCanonicalFields(title: string): CanonicalFields {
  // REEA-1162 — the platform role is read off the RAW token stream, before the
  // head-position shelf-code skip can drop a leading `ps5`, and its tokens are
  // then removed from the model-line scan so the same controller spelled
  // "Sony PS5 DualSense…" / "Sony DualSense PS5…" / "Sony PlayStation 5
  // DualSense…" lands on ONE model line. The field itself still discriminates
  // a real platform split (PS5 vs PS4 game) through compatibleFields.
  const rawTokens = canonicalTokens(title);
  // REEA-1930 — an Arabic title states its colour as an adjective inside the
  // product's name ("حلقات مناديل ملونة فضية على شكل فانوس"); the words after
  // it still name the product (the shape), so they stay in the line.
  const arabicTitle = /[\u0600-\u06FF]/.test(title);
  const platform = platformOfTokens(rawTokens);
  const tokens = identityTokens(rawTokens.filter((t) => !PLATFORM_TOKENS.has(t)));

  // REEA-254 — the brand ROLE is evidence only when a known-brand word
  // actually appears. The old fallback consumed the first token as brand even
  // when it was really the model-family opener ("iPhone 17 Pro Max …" lost
  // "iphone17" from the model line AND collided with the same device listed
  // with its brand: brand `iphone17` ≠ `apple`). With no vocabulary brand the
  // field stays empty — missing fields never block a merge (partial-match
  // rule), so the branded and unbranded spellings of one device converge on
  // the same tuple instead of forming two cards.
  // REEA-280: the tokenizer joins a size figure to the word before it
  // ("Samsung 55" → `samsung55`), so the role also reads through the digit
  // tail — the brand FIELD keeps the vocabulary word itself, so a titled
  // "Samsung 75" and a titled "Samsung" agree on `samsung`.
  const brandOf = (t: string): string => {
    if (BRANDS.has(t)) return t;
    const stem = t.replace(/\d+$/, "");
    return BRANDS.has(stem) ? stem : "";
  };
  let brandIdx = tokens.findIndex((t) => brandOf(t) !== "");
  if (brandIdx < 0) brandIdx = -1;
  const brand = brandIdx < 0 ? "" : brandOf(tokens[brandIdx]);

  const line: string[] = [];
  let storage = "";
  let color = "";
  let gradeWord = "";
  let gradeLetter = "";
  let stopped = false;
  let stoppedAfterStorage = false;
  let pendingColorWord = "";

  // A condition badge can precede the brand ("Pre-Owned Apple iPhone 17 Pro"),
  // and the tokenizer splits the hyphen into `pre` + `owned`, so neither token
  // reaches the main loop below. The grade slot is identity: a pre-owned
  // listing is not the new SKU, and it must not fold into it.
  for (let i = 0; i < brandIdx; i++) {
    const t = tokens[i];
    if (t === "pre" && tokens[i + 1] === "owned") {
      if (!gradeWord) gradeWord = "pre-owned";
      i += 1;
      continue;
    }
    if (GRADE_WORDS.has(t) || t === "open-box") {
      if (!gradeWord) gradeWord = t === "open-box" ? "open-box" : t;
      if (tokens[i + 1] && GRADE_LETTERS.has(tokens[i + 1])) gradeLetter = tokens[++i];
    }
  }

  for (let i = brandIdx + 1; i < tokens.length; i++) {
    const t = tokens[i];

    // "Pre-Owned" split across two tokens is one condition badge.
    if (t === "pre" && tokens[i + 1] === "owned") {
      if (!gradeWord) gradeWord = "pre-owned";
      i += 1;
      continue;
    }

    // Grade: vocabulary word, optional single-letter grade after it
    // ("grade b" / "b" directly after the word). Never closes the model line.
    if (GRADE_WORDS.has(t) || t === "open-box") {
      if (!gradeWord) gradeWord = t === "open-box" ? "open-box" : t;
      if (tokens[i + 1] && GRADE_LETTERS.has(tokens[i + 1])) {
        gradeLetter = tokens[++i];
      }
      continue;
    }
    if (t === "grade" && tokens[i + 1] && GRADE_LETTERS.has(tokens[i + 1])) {
      gradeLetter = tokens[++i];
      continue;
    }
    if (GRADE_LETTERS.has(t) && gradeWord && !gradeLetter) {
      gradeLetter = t;
      continue;
    }

    if (RAM_QUANTITY_RE.test(t)) continue; // RAM restatement, ignored.

    // REEA-1109 — Xcite spells the capacity glued to the device word
    // ("Samsung Galaxy Z Fold7 5G 512Phone - Black" = the 512 GB phone). The
    // tokenizer leaves it as `512phone`, which is neither a storage token nor
    // noise, so it rode in the model line and forked the 512 GB tier into a
    // separate single-retailer card beside the merged 512 GB card. Normalise
    // the glued form onto the storage slot it names.
    const gluedStorage = /^(\d{2,4})phone$/.exec(t);
    if (gluedStorage) {
      const candidate = `${gluedStorage[1]}gb`;
      if (!storage || storageAmount(candidate) > storageAmount(storage)) {
        storage = candidate;
        stopped = true;
        stoppedAfterStorage = true;
      }
      continue;
    }

    const m = STORAGE_RE.exec(t);
    if (m) {
      // A number qualified as RAM right after it ("12gb ram" arriving as
      // separate tokens) is a RAM restatement, not storage (§1 step 2).
      const nx = tokens[i + 1];
      if (nx !== undefined && RAM_WORDS.has(nx)) continue;
      // REEA-1784 — when several figures are stated, the LARGEST is the
      // storage and the smaller ones are RAM ("iPad Pro 8GB 256GB" → 256gb,
      // not the 8gb the retailer happened to print first; golden g0152).
      if (!storage || storageAmount(t) > storageAmount(storage)) {
        storage = t;
        stopped = true;
        stoppedAfterStorage = true;
      }
      continue;
    }

    // A capacity is an attribute, never model-line identity: "20 L" / "650 ml"
    // ride the capacity slot the merge already compares.
    if (CAPACITY_TOKEN_RE.test(t)) continue;

    if (COLORS.has(t)) {
      // A colour word at the START of the line is part of the name, not a
      // colourway ("Black Myth: Wukong"): stopping there left the model line
      // empty, so every Sony PS5 game folded into one card on the shared
      // platform. Once the line carries an identity word, a colour is the
      // variant.
      if (line.length === 0) {
        line.push(t);
        continue;
      }
      color = t;
      if (!arabicTitle) stopped = true;
      continue;
    }

    // Standalone quantities restate what the joined tokens already carry:
    // integer model numbers ride on their word ("fold7"), sizes restate the
    // display ("6.9", REEA-205 — quoted or spelled, like RAM/CPU restatements
    // above). Capacity tokens keep discriminating through STORAGE_RE.
    // REEA-280: a repeated brand word inside one title ("iPad Air … Apple
    // Intelligence …") restates the brand field the same way — the role is
    // evidence once (REEA-254), echoes carry no model-line information.
    if (noised(t) || brandOf(t) !== "" || /^\d+(?:\.\d+)?$/.test(t)) continue;

    if (!stopped) {
      // Single-letter model-line parts ("Galaxy Z Fold7") stay in the line;
      // short one-letter junk only matters once the line has stopped.
      line.push(t);
      continue;
    }
    if (t.length < 2) continue;
    // After the line stopped at storage, an unknown word may be a colour the
    // vocabulary doesn't cover — keep the first such word verbatim (§1).
    if (stoppedAfterStorage && !color && !pendingColorWord && /^[a-z][a-z0-9]*$/.test(t)) {
      pendingColorWord = t;
    }
  }

  // REEA-1178 — a title whose brand token is its LAST word leaves the
  // post-brand scan empty ("Soundcore AeroFit 2 Open-Ear Wireless Earbuds -
  // Anker"), so the tuple had no model line and every merge comparison fell
  // back to the partial-match rule. The card's identity was then borrowed
  // from whichever other member title carried one — live `fb1747d2`: the
  // Anker AeroFit 2 card's slug was derived from an Amazon.eg accessory
  // ("… P47M Cat LED Over Stereo Music Card Support Kids Girls PC") and
  // changed between collection runs. When nothing follows the brand, the
  // head words BEFORE it ARE the product line the shopper sees; read them
  // through the same attribute filters so the title yields its own stable
  // model line instead of borrowing a neighbour's.
  if (line.length === 0 && brandIdx > 0) {
    for (let i = 0; i < brandIdx; i++) {
      const t = tokens[i];
      if (noised(t) || brandOf(t) !== "") continue;
      if (RAM_QUANTITY_RE.test(t)) continue;
      const glued = /^(\d{2,4})phone$/.exec(t);
      if (glued) {
        if (!storage) storage = `${glued[1]}gb`;
        continue;
      }
      if (STORAGE_RE.test(t)) {
        if (!storage) storage = t;
        continue;
      }
      if (COLORS.has(t)) {
        if (!color) color = t;
        continue;
      }
      if (GRADE_WORDS.has(t) || t === "open-box") {
        if (!gradeWord) gradeWord = t;
        continue;
      }
      if (GRADE_LETTERS.has(t) && gradeWord && !gradeLetter) {
        gradeLetter = t;
        continue;
      }
      if (/^\d+(?:\.\d+)?$/.test(t)) continue;
      line.push(t);
    }
  }

  // Grade parts join with "-" so "Renewed Grade B" lands on the spec value
  // REEA-1207 AC 7B-1 — the model line must END at the model code. Retailers
  // append listing prose after the code ("Sony WH-1000XM5 Wireless Industry
  // Leading Noise Canceling ..." vs "Sony Wireless Noise Cancelling
  // Headphones, WH1000XM5 - Black"), and the greedy scan kept that prose in
  // the line, so the same model at two retailers produced two different keys
  // and never merged into one comparison card. When the line carries a
  // code-shaped token and everything after it is descriptive chrome, the line
  // stops at that code. A trailing identity word ("pro", "max", "ultra", ...)
  // is kept, so iPhone 17 Pro and iPhone 17 Pro Max stay two cards (REA-213).
  // A model code is any token mixing letters and digits ("wh1000xm5",
  // "ch720n", "1000xm5", "fold7") — the shelf-code shape used by the merge
  // containment rule is narrower and misses the digit-led spellings.
  const isModelCode = (t: string): boolean => t.length >= 3 && /[a-z]/.test(t) && /\d/.test(t);
  // A hyphenated shelf code ("WH-1000XM5") tokenizes into a short letter
  // fragment plus the code ("wh", "1000xm5"); another retailer spells the same
  // code unbroken ("wh1000xm5"). Joining the fragment onto its code makes the
  // two spellings one token so the merge sees one model line.
  for (let i = 0; i + 1 < line.length; i += 1) {
    // Only the "WH-1000XM5" split shape: a short letter fragment glued to a
    // DIGIT-LED code ("1000xm5"). "Galaxy Z Fold7" keeps its "z fold7"
    // spelling so existing slugs stay stable.
    if (/^[a-z]{2,3}$/.test(line[i]) && isModelCode(line[i + 1])) {
      line.splice(i, 2, line[i] + line[i + 1]);
      i -= 1;
    }
  }
  // An accessory title's tail IS its identity ("Silicone Case", "Screen
  // Protector"): the class gate already keeps accessories out of the device
  // card, so the prose truncation must not flatten them onto the device's
  // model line here.
  const accessoryTitle = isAccessoryTitle(title);
  let lastCode = -1;
  for (let i = 0; i < line.length; i += 1) if (isModelCode(line[i])) lastCode = i;
  if (lastCode >= 0 && lastCode < line.length - 1) {
    const tail = line.slice(lastCode + 1);
    // A tail that carries ANOTHER code is a second shelf identity (the
    // regional suffix shape "U8000F 4K Smart TV UA75U8000FUXZN"), not prose:
    // the containment rule already reconciles that shape, so the line keeps
    // its tokens.
    const carriesCode = tail.some(isModelCode);
    // The line ends at its last identity token: "17 Pro Max" keeps both
    // words, "AeroFit 2 Open-Ear Wireless Earbuds" keeps "open" and drops the
    // rest of the prose.
    let lastIdentity = -1;
    for (let i = 0; i < tail.length; i += 1) {
      if (MODEL_IDENTITY_SUFFIX.has(tail[i])) lastIdentity = i;
    }
    // Prose is a long descriptive word ("industry", "canceling") or a lone
    // form-factor token ("over"). A short multi-word class tail ("4K Smart
    // TV") is part of the family description, so the line keeps it and the
    // existing containment rule reconciles the retailer's suffix code.
    // Marketing prose is a run of words ("Industry Leading Noise Canceling
    // ..."). A short product-class tail ("Wireless Headphones") names what the
    // thing IS and stays in the line, so a sibling model still shares that
    // token with the card it belongs beside.
    // REEA-1817 — a two-word tail led by a long descriptive word is still
    // prose ("canceling alexa" after the noise words were removed): without
    // this, the "&" separator pass shortened the tail below the old
    // three-token threshold and the model line kept "canceling alexa".
    // A two-word tail is only prose when the FIRST word is descriptive; an
    // IKEA series code followed by the item name ("365+ VÄRDEFULL Peeler")
    // names the product, so it keeps both words (the old rule flattened every
    // IKEA 365+ item onto "ikea365" and folded the whole series into one card).
    const proseTail =
      (tail.length >= 3 && tail.some((t) => t.length >= 6)) ||
      (tail.length === 1 && tail[0].length >= 4) ||
      (tail.length >= 2 &&
        tail[0].length >= 8 &&
        !MODEL_IDENTITY_SUFFIX.has(tail[0]));
    // A series name ("ikea365") is code-shaped but names a product line, and
    // the words after it ARE the item ("365+ VÄRDEFULL Peeler"). Only a real
    // shelf code (a short prefix, "wh1000xm5") ends the line at the code.
    const seriesCode = /^[a-z]{4,}\d+$/.test(line[lastCode] ?? "");
    if (accessoryTitle) {
      // keep the whole line
    } else if (lastIdentity >= 0) {
      line.length = lastCode + 1 + lastIdentity + 1;
    } else if (!carriesCode && proseTail && !seriesCode) {
      line.length = lastCode + 1;
    }
  }

  // renewed-grade-b; absent grade means new; a lone grade letter stands alone.
  const gradeParts: string[] = [];
  if (gradeWord) gradeParts.push(gradeWord);
  if (gradeLetter) gradeParts.push("grade-" + gradeLetter);

  return {
    brand,
    modelLine: canonicalModelLine(line, REGION_QUALIFIER_RE.test(title)).join(" "),
    platform,
    storage,
    color: color || pendingColorWord,
    grade: gradeParts.join("-") || "new",
    // REEA-1642 — read off the same fetched title, never from a catalog row.
    modelNumber: modelNumberOf(title),
    capacity: capacityOf(title),
  };
}

/**
 * REEA-254 — title → tuple mapping cache. The same live title is re-read on
 * every merge comparison and per color swatch within one query; a bounded
 * insertion-ordered map makes the mapping a stable function for the whole
 * query, so consecutive loads of one fetched set converge on the identical
 * merge. Entries are frozen at compute time — callers copy the tuple before
 * seeding group fields (see buildGroups), so a cached value is never mutated.
 *
 * The window covers a whole category, not one query: the category page parses
 * every row's title to derive its storage/colour facets, and at 256 entries a
 * 12k-product category evicted itself on every request (re-parsing all titles
 * cost ~700 ms per page view). 20k holds the largest category plus headroom;
 * the entries are small strings.
 */
const FIELD_CACHE_MAX = 20_000;
const fieldCache = new Map<string, CanonicalFields>();

export function canonicalFields(title: string): CanonicalFields {
  const cached = fieldCache.get(title);
  if (cached !== undefined) return cached;
  const fields = computeCanonicalFields(title);
  if (fieldCache.size >= FIELD_CACHE_MAX) {
    // Oldest-first eviction keeps the window on the titles the live fan-out
    // actually carries; a miss just recomputes — nothing is bundled.
    const oldest = fieldCache.keys().next();
    if (!oldest.done) fieldCache.delete(oldest.value);
  }
  fieldCache.set(title, fields);
  return fields;
}

/**
 * Join non-empty fields with `|` (spec §1 step 4). REEA-310: the default
 * grade carries no identity — §1 itself defines an absent grade as `new`,
 * and the join rule already drops empty fields, so the default rides in the
 * rendered key exactly like a missing one. An explicit grade
 * ("renewed-grade-b") still discriminates. Field-level equality is
 * unchanged: compatibleFields compares the tuple, not this string.
 */
export function canonicalKey(title: string): string {
  const f = canonicalFields(title);
  // REEA-1162 — the platform slot rides after the model line when the title
  // names one; an empty platform is dropped exactly like every other missing
  // field, so the pinned spec examples keep their key shape.
  return [f.brand, f.modelLine, f.platform, f.storage, f.color, f.grade === "new" ? "" : f.grade]
    .filter((v) => v !== "")
    .join("|");
}

/**
 * REEA-280 — model-line containment. One retailer truncates its tail while
 * another appends listing chrome ("Crystal UHD U8000F Smart TV" vs
 * "... 4K Smart TV UA75U8000FUXZN"). The shorter line must sit at the head
 * of the longer one, token by token, and everything the long side adds after
 * it must be LISTING CHROME: a noise/descriptor word, a colour word, a lone
 * letter, or a retailer code shape (letters + digits — "ua75u8000fuxzn").
 * A plain word is identity: "Pro" vs "Pro Max" (REA-213 tiering) keeps two
 * cards. At the head position, two retailer-code tokens agree when one is a
 * prefix of the other — the shelf suffix ("...uxzn") restates the family
 * code ("u8000f" shape), it does not fork the SKU.
 */
const CODE_SHAPE = /^(?:[a-z]{1,3}\d|\d[a-z]{1,3}\d)/;

function isCodeShape(token: string): boolean {
  return CODE_SHAPE.test(token) && /\d/.test(token) && /[a-z]/.test(token);
}

/** Hardware/software spec words a retailer appends after the model line:
 *  "Slim Disc Edition - AMD Ryzen Zen 2 / 16 GB / 1 TB" is the same console as
 *  "Slim - Disc Console", and "10-Core Graphics, MacOS" is the same laptop.
 *  They are chrome, not identity. */
const SPEC_CHROME = new Set([
  "amd", "ryzen", "intel", "core", "graphics", "macos", "windows",
  "snapdragon", "nvidia", "geforce", "rtx", "gtx", "ddr", "nvme", "ssd",
  "hexa", "octa", "cpu", "gpu", "chip", "chipset", "processor", "edition",
]);

/** A lone chrome word may ride after the shared head of the shorter line. */
function isChromeWord(token: string): boolean {
  return (
    noised(token) ||
    COLORS.has(token) ||
    COLOR_PREFIXES.has(token) ||
    SPEC_CHROME.has(token) ||
    // REEA-1784 — a cable/length figure ("3m", "1.5m", "70in") is the
    // listing's variant, not the model: the same Govee light strip is listed
    // with and without its length (golden g0168).
    /^\d+(?:\.\d+)?(?:m|cm|mm|ft|in|inch)$/.test(token) ||
    /^[a-z]$/.test(token)
  );
}

/** Two shelf codes of one family agree when the SHORTER one's digit run and
 *  letter run both appear in the longer ("8000f" rides inside
 *  "ua75u8000fuxzn", the retailer's regional suffix), while sibling codes
 *  still disagree: different digits ("7000" vs "8000") or different letters
 *  ("a25" vs "s25") break one of the two runs. */
function codesAgree(a: string, b: string): boolean {
  const [shortTok, longTok] = a.length <= b.length ? [a, b] : [b, a];
  if (longTok.startsWith(shortTok)) return true;
  const digits = (s: string): string => s.replace(/\D/g, "");
  const letters = (s: string): string => s.replace(/\d/g, "");
  const sd = digits(shortTok);
  return sd.length >= 2 && digits(longTok).includes(sd) && letters(longTok).includes(letters(shortTok));
}

function headTokensAgree(shortToken: string, longToken: string): boolean {
  if (shortToken === longToken) return true;
  if (shortToken.length >= 2 && longToken.startsWith(shortToken)) return true;
  if (shortToken.length >= 2 && shortToken.startsWith(longToken)) return true;
  // Two shelf codes of one family: the shorter code's digit + letter runs
  // ride inside the suffixed one.
  return isCodeShape(shortToken) && isCodeShape(longToken) && codesAgree(shortToken, longToken);
}

export function lineCompatible(a: string, b: string): boolean {
  if (a === b) return true;
  const at = a.split(" ").filter(Boolean);
  const bt = b.split(" ").filter(Boolean);
  // REEA-1930 — a model line is a set of words: the same console is written
  // "Slim Disc Console" and "Disc Console Slim", and the retailer's own word
  // order is not identity.
  if (at.length === bt.length && [...at].sort().join(" ") === [...bt].sort().join(" ")) {
    return true;
  }
  const [short, long] = at.length <= bt.length ? [at, bt] : [bt, at];
  if (!short.every((t, i) => headTokensAgree(t, long[i] ?? ""))) return false;
  // The long tail must be chrome only — a real word extends the identity.
  return long.slice(short.length).every((t) => isChromeWord(t) || isCodeShape(t));
}

/**
 * Group-membership equality. Exact equality of every field non-empty on BOTH
 * sides: missing fields never block a merge (partial-match rule), present
 * ones must agree — different storage/color/grade/model-line stay separate.
 * REEA-280: the model line agrees under containment too (lineCompatible),
 * one short head spelling over several long retailer tails.
 */
export function compatibleFields(a: CanonicalFields, b: CanonicalFields): boolean {
  // REEA-1665 — every slot is read through stringField: a tuple restored from
  // a store written before a slot existed has no key for it, and `undefined`
  // must behave like the empty (unknown) field the partial-match rule already
  // covers. Without this, `undefined !== ""` let an absent model number reach
  // modelNumbersAgree and throw out of the seen-recently fold.
  const pairs: [string, string][] = [
    [stringField(a.brand), stringField(b.brand)],
    // REEA-1162 — a platform named on BOTH sides must agree ("EA FC 27 PS5" ≠
    // "EA FC 27 PS4"); a spelling that omits it still joins through the
    // partial-match rule, exactly like a missing storage/colour.
    [stringField(a.platform), stringField(b.platform)],
    [stringField(a.storage), stringField(b.storage)],
    [stringField(a.color), stringField(b.color)],
    [stringField(a.grade), stringField(b.grade)],
  ];
  for (const [x, y] of pairs) {
    if (x !== "" && y !== "" && x !== y) return false;
  }
  // REEA-1642 — a stated capacity is identity, exactly like storage: a 5 kg
  // washing machine is not its 7 kg sibling even when both titles print the
  // same model code ("Wansa 5 kg" vs "Wansa 7 kg" already merged today because
  // the bare figure never entered the tuple). Only titles that BOTH state a
  // capacity are compared; a missing field never blocks a merge.
  const aCapacity = stringField(a.capacity);
  const bCapacity = stringField(b.capacity);
  if (aCapacity !== "" && bCapacity !== "" && aCapacity !== bCapacity) return false;
  // REEA-1642 — the manufacturer model number is identity evidence and, when
  // both titles print one, it DECIDES the merge: the retailer prose around it
  // ("SBS 650L 23 C.F" vs "Side By Side 650L, 23 CFT") is not identity. Two
  // different codes are never folded together (AC-2/AC-6).
  const aModelNumber = stringField(a.modelNumber);
  const bModelNumber = stringField(b.modelNumber);
  if (aModelNumber !== "" && bModelNumber !== "") {
    if (!modelNumbersAgree(aModelNumber, bModelNumber)) return false;
    return true;
  }
  const aModelLine = stringField(a.modelLine);
  const bModelLine = stringField(b.modelLine);
  const aStorage = stringField(a.storage);
  const bStorage = stringField(b.storage);
  if (aModelLine !== "" && bModelLine !== "" && !lineCompatible(aModelLine, bModelLine)) {
    return false;
  }
  // REEA-1784 — a title that carries NO model line has almost no identity, so
  // it may only join a product that states the SAME brand, storage, capacity
  // or platform. Before this guard, one empty model line was enough to fold a
  // seasoning bowl into a water dispenser (golden g0100), a water bag into a
  // phone (g0104) and PlayStation VR2 into a Galaxy Fold (g0114): the partial
  // match rule treated a missing model line like a missing colour. A stated
  // identity field is the evidence a partial key needs.
  if (aModelLine === "" || bModelLine === "") {
    const evidence: [string, string][] = [
      [stringField(a.brand), stringField(b.brand)],
      [aStorage, bStorage],
      [aCapacity, bCapacity],
      [stringField(a.platform), stringField(b.platform)],
    ];
    const shared = evidence.some(([x, y]) => x !== "" && y !== "" && x === y);
    if (!shared) return false;
  }
  return true;
}

/**
 * REEA-1167 — the group-membership rule the live results merge uses, lifted
 * here so every consumer of "the same card" (the grouping pass and the
 * seen-recently roll-up) reads ONE identity. Colours merge into one FAMILY
 * card (REEA-254: colour is not a product identity); the rest of the tuple must
 * agree under the partial-match rule above. The catalog keeps colour as a
 * VARIANT axis instead (`sameSkuCompatible` below), so each colourway is its
 * own product row inside the family.
 */
export function mergeCompatible(a: CanonicalFields, b: CanonicalFields): boolean {
  if (!compatibleFields({ ...a, color: "" }, { ...b, color: "" })) return false;
  const aModelLine = stringField(a.modelLine);
  const bModelLine = stringField(b.modelLine);
  const aStorage = stringField(a.storage);
  const bStorage = stringField(b.storage);
  if (aModelLine === "" && bModelLine === "" && aStorage === "" && bStorage === "") {
    return compatibleFields(a, b);
  }
  return true;
}

/**
 * REEA-1784 (Recovery Plan §3.3 items 2/8) — the CATALOG SKU rule. A product
 * row is one sellable variant: brand + model family + storage + colour +
 * region/condition. Colour is a variant axis, not a free-for-all merge: a
 * Silver and a Cosmic Orange iPhone, or five DualSense colourways, are five
 * product rows linked to one family (`family_id`), so the card can offer a
 * selector and prices are compared only inside a variant. `compatibleFields`
 * already compares every stated attribute (colour and pack/capacity included);
 * this name is the catalog's one call site for that rule.
 */
export function sameSkuCompatible(a: CanonicalFields, b: CanonicalFields): boolean {
  return compatibleFields(a, b);
}

/**
 * REEA-1642 AC-6 — the "cannot be decided" case: the REST of the tuple would
 * fold the two titles, but they print different model numbers. The merge gate
 * keeps them as separate cards, and the grouping pass logs this predicate's
 * hits so an ambiguous identity is never guessed silently. A capacity the
 * titles state differently is a DECIDED difference (5 kg ≠ 7 kg), not an
 * ambiguous one, so it is not reported here.
 */
export function modelIdentityConflict(a: CanonicalFields, b: CanonicalFields): boolean {
  // REEA-1665 — same missing-slot rule as compatibleFields: an absent code is
  // unknown, so it can never be reported as a conflict.
  const aModelNumber = stringField(a.modelNumber);
  const bModelNumber = stringField(b.modelNumber);
  if (aModelNumber === "" || bModelNumber === "") return false;
  if (modelNumbersAgree(aModelNumber, bModelNumber)) return false;
  // A field the two titles state DIFFERENTLY is a decided difference, not an
  // ambiguous one: different capacity, storage, platform, brand or grade is
  // already a reason to keep the cards apart.
  const decided: [string, string][] = [
    [stringField(a.brand), stringField(b.brand)],
    [stringField(a.platform), stringField(b.platform)],
    [stringField(a.storage), stringField(b.storage)],
    [stringField(a.grade), stringField(b.grade)],
    [stringField(a.capacity), stringField(b.capacity)],
  ];
  for (const [x, y] of decided) {
    if (x !== "" && y !== "" && x !== y) return false;
  }
  // Compare the rest of the model line with the code removed: "Refrigerator
  // 650L RS80F64GDTKW" vs "Refrigerator 650L RS80F64GDTKX" is one product
  // whose colour-suffixed codes disagree — the undecidable case AC-6 wants
  // logged. Two genuinely different families ("Refrigerator 650L" vs
  // "Side By Side 650L") are decided by their own words and stay quiet.
  const aLine = stripModelCode(stringField(a.modelLine), aModelNumber);
  const bLine = stripModelCode(stringField(b.modelLine), bModelNumber);
  if (aLine !== "" && bLine !== "" && !lineCompatible(aLine, bLine)) return false;
  return true;
}

/** The model line without its own model code, for the AC-6 comparison. */
function stripModelCode(modelLine: string | undefined, modelNumber: string | undefined): string {
  const code = stringField(modelNumber);
  return stringField(modelLine)
    .split(" ")
    .filter((token) => token !== code)
    .join(" ")
    .trim();
}

/* ---------------------------------------------------------------------------
 * REEA-1589 — consumable (grocery/pharmacy) cross-retailer identity.
 *
 * The canonical tuple above is device-shaped: a brand token plus a model line
 * plus a capacity. A grocery/pharmacy shelf has no model line — two retailers
 * carrying the same 24-tablet Panadol pack spell it "Panadol Extra Tablets
 * 24's" and "Panadol Extra Pain Relief Tablets 24tablets", so the model lines
 * differ and `mergeCompatible` forks one product into two single-retailer
 * cards. Measured on the W49 pharmacy/grocery panel: 10/90 primary cards
 * carried two in-market Kuwait merchants, so no pharmacy card could compare
 * the chains that stock the product (criterion 3 of this ticket).
 *
 * This is a SECOND, deliberately narrow merge rule for the consumable aisles
 * only (food / beverage / personal-care / household / medicine / produce, the
 * same class table the scope gate owns). It reads only the fetched titles:
 *  - same first identity token (the brand anchor, e.g. "panadol", "garnier");
 *  - same pack size when both titles name one (24 tablets ≡ 24's ≡ 24 ct,
 *    400 ml ≡ 400ml); a different size never merges;
 *  - a product-form conflict never merges (shampoo ≠ conditioner, soap ≠
 *    body wash) — a form named on one side must appear on the other;
 *  - the remaining identity words of one title must be a subset of the other
 *    ("Dove Beauty Cream Bar Soap Pink" ⊂ "Dove Soap Pink" is one product;
 *    "Nivea Sun SPF50" vs "Nivea Sun SPF30" is two, so neither is a subset).
 * Nothing is bundled: every value comes from the two live titles.
 * ------------------------------------------------------------------------- */

const CONSUMABLE_CLASS_IDS: ReadonlySet<string> = new Set([
  "food",
  "beverage",
  "personal-care",
  "household",
  "medicine",
  "produce",
]);

/** Packaging / pack-count words that never identify a product. */
const PACK_NOISE: ReadonlySet<string> = new Set([
  "pack", "packs", "packet", "packets", "pcs", "pc", "pieces", "piece",
  "count", "ct", "unit", "units", "bottle", "bottles", "box", "boxes",
  "tube", "tubes", "jar", "jars", "can", "cans", "tin", "tins", "sachet",
  "sachets", "carton", "cartons", "bag", "bags", "value", "multipack",
  "assorted", "single", "total",
]);

/** Product forms: a form word on both sides must AGREE, never conflict. */
const FORM_WORDS: ReadonlySet<string> = new Set([
  "shampoo", "conditioner", "soap", "toothpaste", "mouthwash", "detergent",
  "bleach", "sunscreen", "serum", "cream", "lotion", "gel", "spray", "oil",
  "milk", "powder", "juice", "water", "coffee", "tea", "rice", "flour",
  "sugar", "dates", "honey", "cheese", "yogurt", "butter", "wipes",
  "sanitizer", "deodorant", "tissue", "tablets", "capsules", "caplets",
  "syrup", "drops", "solution", "chocolate", "edp", "edt", "edc",
  // REEA-1674 — grocery/pharmacy forms the brand-family fold needs. A diaper
  // or formula pack has no model line at all, so the form is the family key.
  "diaper", "diapers", "formula", "wash", "cleanser",
  // Arabic forms, folded by foldArabicForMatch (ه/ي finals).
  "شامبو", "بلسم", "صابون", "معجون", "غسول", "كريم", "لوشن", "جل", "بخاخ",
  "سيروم", "زيت", "حليب", "مسحوق", "قهوه", "شاي", "ارز", "دقيق", "سكر",
  "تمر", "عسل", "جبن", "زبادي", "زبده", "مناديل", "معقم", "مزيل", "واقي",
  "شمس", "اقراص", "كبسولات", "حبوب", "شراب", "قطره",
]);

/** REEA-1674 — a pack size normalized to one measurable base unit. Volume
 *  (`ml`), mass (`g`) and a count (`ct`) are the only bases; the comparison
 *  converts every spelling onto one of them, so "50 ml" / "50ml" / "1.7 oz"
 *  and "24 tablets" / "24's" can be compared instead of forking one pack. */
interface ConsumableSize {
  unit: "ml" | "g" | "ct";
  value: number;
}

/** Unit → base-unit conversion(s). `oz` yields BOTH a fluid volume and a
 *  mass because a retailer's "16 Oz" can mean either; a same-unit pair inside
 *  tolerance is what confirms the pack, so both spellings meet their twin.
 *  Arabic units are the same role after foldArabicForMatch (أقراص → اقراص). */
const SIZE_UNIT_FACTORS: Readonly<
  Record<string, readonly { unit: ConsumableSize["unit"]; factor: number }[]>
> = {
  ml: [{ unit: "ml", factor: 1 }],
  l: [{ unit: "ml", factor: 1000 }],
  litre: [{ unit: "ml", factor: 1000 }],
  liter: [{ unit: "ml", factor: 1000 }],
  litres: [{ unit: "ml", factor: 1000 }],
  liters: [{ unit: "ml", factor: 1000 }],
  g: [{ unit: "g", factor: 1 }],
  gm: [{ unit: "g", factor: 1 }],
  gram: [{ unit: "g", factor: 1 }],
  grams: [{ unit: "g", factor: 1 }],
  kg: [{ unit: "g", factor: 1000 }],
  mg: [{ unit: "g", factor: 0.001 }],
  oz: [{ unit: "ml", factor: 29.5735 }, { unit: "g", factor: 28.3495 }],
  tablet: [{ unit: "ct", factor: 1 }],
  tablets: [{ unit: "ct", factor: 1 }],
  tab: [{ unit: "ct", factor: 1 }],
  tabs: [{ unit: "ct", factor: 1 }],
  caplet: [{ unit: "ct", factor: 1 }],
  caplets: [{ unit: "ct", factor: 1 }],
  capsule: [{ unit: "ct", factor: 1 }],
  capsules: [{ unit: "ct", factor: 1 }],
  softgel: [{ unit: "ct", factor: 1 }],
  softgels: [{ unit: "ct", factor: 1 }],
  sachet: [{ unit: "ct", factor: 1 }],
  sachets: [{ unit: "ct", factor: 1 }],
  pcs: [{ unit: "ct", factor: 1 }],
  pc: [{ unit: "ct", factor: 1 }],
  pieces: [{ unit: "ct", factor: 1 }],
  piece: [{ unit: "ct", factor: 1 }],
  count: [{ unit: "ct", factor: 1 }],
  ct: [{ unit: "ct", factor: 1 }],
  مل: [{ unit: "ml", factor: 1 }],
  لتر: [{ unit: "ml", factor: 1000 }],
  جم: [{ unit: "g", factor: 1 }],
  غرام: [{ unit: "g", factor: 1 }],
  كجم: [{ unit: "g", factor: 1000 }],
  كغ: [{ unit: "g", factor: 1000 }],
  مغ: [{ unit: "g", factor: 0.001 }],
  قرص: [{ unit: "ct", factor: 1 }],
  اقراص: [{ unit: "ct", factor: 1 }],
  كبسوله: [{ unit: "ct", factor: 1 }],
  كبسولات: [{ unit: "ct", factor: 1 }],
  حبه: [{ unit: "ct", factor: 1 }],
  حبات: [{ unit: "ct", factor: 1 }],
  حبوب: [{ unit: "ct", factor: 1 }],
};

/** REEA-1674 — parse every pack-size span in a folded title onto the base
 *  units. The spans are the same ones the identity scan removes, so a size
 *  never leaks into the variant words. */
function parseConsumableSizes(foldedRaw: string): ConsumableSize[] {
  const out: ConsumableSize[] = [];
  const add = (raw: string, unitRaw: string): void => {
    const factors =
      SIZE_UNIT_FACTORS[unitRaw.toLowerCase()] ?? SIZE_UNIT_FACTORS[unitRaw];
    if (!factors) return;
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return;
    for (const f of factors) out.push({ unit: f.unit, value: n * f.factor });
  };
  for (const m of foldedRaw.matchAll(SIZE_RE)) add(m[1], m[2]);
  for (const m of foldedRaw.matchAll(SIZE_AR_RE)) add(m[1], m[2]);
  for (const m of foldedRaw.matchAll(COUNT_S_RE)) add(m[1], "ct");
  return out;
}

/** REEA-1674 — two pack statements agree when a same-unit pair is within a
 *  small tolerance ("1.7 oz" = 50.27 ml ≈ 50 ml; "1 L" = 1000 ml). A missing
 *  size on either side never blocks a merge (the partial-match rule). A
 *  different pack ("24 tablets" ≠ "48 tablets") still refuses. */
function consumableSizesAgree(
  a: readonly ConsumableSize[],
  b: readonly ConsumableSize[],
): boolean {
  if (a.length === 0 || b.length === 0) return true;
  for (const x of a) {
    for (const y of b) {
      if (x.unit !== y.unit) continue;
      const scale = Math.max(Math.abs(x.value), Math.abs(y.value), 1);
      if (Math.abs(x.value - y.value) <= Math.max(scale * 0.02, 0.5)) return true;
    }
  }
  return false;
}

const SIZE_RE =
  /(\d+(?:\.\d+)?)\s*(ml|l|litres?|liters?|grams?|gm|kg|mg|g|oz|gb|tb|tablets?|tabs?|caplets?|capsules?|softgels?|sachets?|pcs|pieces?|count|ct)\b/gi;
/** Arabic pack sizes: "24 قرص", "400 مل", "1 كجم". */
const SIZE_AR_RE = /(\d+(?:\.\d+)?)\s*(مل|لتر|جم|غرام|كجم|كغ|مغ|اقراص|قرص|كبسولات|كبسوله|حبوب|حبه|حبات)/g;
/** A bare apostrophe-s pack count ("24's"). */
const COUNT_S_RE = /(\d+)\s*'s\b/gi;

/** The audience a product is for. A stated audience on both sides must agree;
 *  one side naming it is the same product ("For Him" is not a line word). */
const AUDIENCE_WORDS: Readonly<Record<string, string>> = {
  men: "men", man: "men", him: "men", male: "men", gents: "men",
  women: "women", woman: "women", her: "women", female: "women", ladies: "women",
  unisex: "unisex", boys: "boys", boy: "boys", girls: "girls", girl: "girls",
};

/** Stop words that carry no identity in a consumable title. */
const CONSUMABLE_STOP: ReadonlySet<string> = new Set([
  "the", "and", "for", "with", "of", "in", "on", "to", "from", "by", "per",
  "new", "original", "fresh", "premium", "quality", "best", "special",
  "offer", "price", "imported", "local",
  // REEA-1898 — descriptors a store appends to the same pack ("Pure Basmati",
  // "Natural Honey", "Classic"). They do not change the sellable unit, so they
  // are not identity words.
  "pure", "natural", "classic", "supreme", "deluxe", "advanced",
  "essential", "free", "bonus", "selected", "finest",
  "follow", "up", "frozen", "moussant",
  // The audience a fragrance/body product is for is not its line.
  "men", "women", "man", "woman", "him", "her", "unisex", "ladies", "gents",
]);

function consumableTokens(
  title: string,
  requireClass = true,
): { brand: string; sizes: ConsumableSize[]; variants: Set<string>; forms: Set<string>; audience: Set<string> } | null {
  const classes = [...titleProductClasses(title)].filter((id) => CONSUMABLE_CLASS_IDS.has(id));
  if (requireClass && classes.length === 0) return null;
  const foldedRaw = foldArabicForMatch(normalizedTitle(title))
    // One concentration, several spellings: "Eau de Parfum" / "Parfum" / "EDP".
    .replace(/\beau de parfum\b/g, " edp ")
    .replace(/\beau de toilette\b/g, " edt ")
    .replace(/\beau de cologne\b/g, " edc ")
    .replace(/\bparfum\b/g, " edp ")
    // "Stage 2" and "2" name the same follow-up formula stage.
    .replace(/\bstage\s*(\d{1,2})\b/g, " $1 ");
  const sizes = parseConsumableSizes(foldedRaw);
  // Remove the pack-size spans BEFORE tokenising, so "24's", "24tablets" and
  // "24 tablets" all leave no stray "24"/"s"/"24tablets" identity word behind.
  const withoutSizes = foldedRaw
    .replace(SIZE_RE, " ")
    .replace(SIZE_AR_RE, " ")
    .replace(COUNT_S_RE, " ")
    .replace(/[^a-z0-9\u0600-\u06FF]+/g, " ")
    .trim();
  if (withoutSizes === "") return null;
  const raw = withoutSizes.split(" ").filter(Boolean);
  const forms = new Set<string>();
  const variants = new Set<string>();
  const audience = new Set<string>();
  let brand = "";
  for (const token of raw) {
    if (token.length === 1 && /[a-z]/.test(token)) continue; // stray "s" from "24's"
    const audienceWord = AUDIENCE_WORDS[token];
    if (audienceWord) {
      audience.add(audienceWord);
      continue;
    }
    if (CONSUMABLE_STOP.has(token) || PACK_NOISE.has(token)) continue;
    if (FORM_WORDS.has(token)) {
      forms.add(token);
      continue;
    }
    if (!/^[a-z0-9\u0600-\u06FF]/.test(token)) continue;
    if (/^\d/.test(token)) {
      // A numeric token that is not a parsed size still identifies the SKU
      // ("SPF50") — keep it as a variant word.
      variants.add(token);
      continue;
    }
    if (brand === "") {
      brand = token;
      continue;
    }
    variants.add(token);
  }
  if (brand === "" && variants.size === 0 && forms.size === 0) return null;
  return { brand, sizes, variants, forms, audience };
}

/**
 * REEA-1674 — the brand-family identity a consumable title names, for the
 * category shelf's family fold. Two live titles belong to one family when they
 * name the same product form and a shared brand anchor (a token that is one
 * listing's brand and appears in another's title — "Sanita Bambi" and "Bambi"
 * are one diaper family). Only the fetched titles are read; no alias table is
 * bundled. Returns null when the title names no consumable form, so the fold
 * never touches devices, accessories or form-less pharmacy titles (where the
 * strict pack-size rule still decides).
 */
export interface ConsumableFamilyIdentity {
  /** The first identity token (the brand anchor) from the live title. */
  brand: string;
  /** The product form the title names (shampoo/soap/diaper/…). */
  form: string;
  /** Every non-form identity token, the brand-family alias surface. */
  tokens: Set<string>;
}

export function consumableFamilyIdentity(title: string): ConsumableFamilyIdentity | null {
  const t = consumableTokens(title);
  if (!t) return null;
  const form = [...t.forms].sort()[0] ?? "";
  if (form === "") return null;
  const tokens = new Set<string>();
  if (t.brand) tokens.add(t.brand);
  for (const v of t.variants) tokens.add(v);
  return { brand: t.brand, form, tokens };
}

/** REEA-1674 — true when the title belongs to a consumable aisle. Used by the
 *  shelf-breadth policy so the comparison-only rule is scoped to the grocery/
 *  pharmacy shelves the ticket names, never to electronics. */
/** REEA-1898 — the brand anchor a consumable title names (the first
 *  identity token), or "". Groceries have no model line and no stored brand,
 *  so this is the only blocking key the shelf offers. */
export function consumableBrandOf(title: string): string {
  return consumableTokens(title)?.brand ?? "";
}

/** REEA-1898 — the identity words a consumable title names (brand excluded,
 *  pack sizes/forms/descriptors removed). Two titles are one product only when
 *  these sets are equal; a subset allowed an Argan oil onto a plain coconut
 *  one. */
export function consumableIdentityWords(title: string): Set<string> | null {
  const t = consumableTokens(title);
  return t ? t.variants : null;
}

export function isConsumableTitle(title: string): boolean {
  return [...titleProductClasses(title)].some((id) => CONSUMABLE_CLASS_IDS.has(id));
}

/**
 * True when `branded` names a brand and `bare` omits it: the bare title's
 * first identity token must be a product-line word the branded title prints.
 * The rest of the line is compared by the caller (exact containment, then a
 * token-similarity floor).
 */
function brandOmittedCompatible(
  branded: { brand: string; variants: Set<string> },
  bare: { brand: string; variants: Set<string> },
): boolean {
  if (branded.brand === "" || bare.brand === "") return false;
  return branded.variants.has(bare.brand);
}

/** The shared anchor: pack, form, audience and brand, plus each side's
 *  identity words after a brand-omitted twin is normalised. Null when the
 *  pair cannot be one product. */
function consumableAnchored(
  a: { brand: string; sizes: ConsumableSize[]; variants: Set<string>; forms: Set<string>; audience: Set<string> },
  b: { brand: string; sizes: ConsumableSize[]; variants: Set<string>; forms: Set<string>; audience: Set<string> },
): { aVariants: Set<string>; bVariants: Set<string> } | null {
  // A different pack size is a different SKU ("24 tablets" ≠ "48 tablets").
  // REEA-1674 — the comparison reads pack-form tolerance: "50 ml" / "50ml" /
  // "1.7 oz" and "24 tablets" / "24's" are one pack, not two spellings that
  // fork the card.
  if (!consumableSizesAgree(a.sizes, b.sizes)) return null;
  // A form named on both sides must agree (shampoo ≠ conditioner); a form on
  // one side must be restated on the other, else the identity words decide.
  if (a.forms.size > 0 && b.forms.size > 0) {
    const sharedForm = [...a.forms].some((f) => b.forms.has(f));
    if (!sharedForm) return null;
  }
  // A stated audience on both sides must agree: "Woman Extreme" is not
  // "Extreme For Him". One side naming it is not a conflict.
  if (a.audience.size > 0 && b.audience.size > 0) {
    const sharedAudience = [...a.audience].some((x) => b.audience.has(x));
    if (!sharedAudience) return null;
  }
  // The brand anchor: the same brand, or one store omits it. A brandless
  // title's first identity token is then a product-line word.
  let aVariants = a.variants;
  let bVariants = b.variants;
  if (a.brand !== b.brand) {
    if (a.brand === "" || b.brand === "") {
      // One title names no brand at all ("Shampoo 400 ml"): compare its line
      // to the branded side's line, and let the branded side keep the anchor.
      const bare = a.brand === "" ? aVariants : bVariants;
      const branded = a.brand === "" ? bVariants : aVariants;
      if (bare.size === 0) return null;
      if (![...bare].every((token) => branded.has(token))) return null;
    } else if (brandOmittedCompatible(a, b)) {
      bVariants = new Set([b.brand, ...b.variants]);
    } else if (brandOmittedCompatible(b, a)) {
      aVariants = new Set([a.brand, ...a.variants]);
    } else {
      return null;
    }
  }
  return { aVariants, bVariants };
}

/**
 * REEA-1589 — true when two live consumable titles name the same product under
 * the narrow grocery/pharmacy rule documented above. Pure; deterministic on the
 * two titles (no query, no catalogue, no clock). The live shelf folds a
 * descriptor tail ("Beauty Cream Bar") onto the shorter spelling; the catalog
 * uses the stricter `consumableCatalogJoin`.
 */
export function consumableMergeCompatible(
  aTitle: string,
  bTitle: string,
  requireClass = true,
): boolean {
  const a = consumableTokens(aTitle, requireClass);
  const b = consumableTokens(bTitle, requireClass);
  if (!a || !b) return false;
  const anchored = consumableAnchored(a, b);
  if (!anchored) return false;
  const [small, large] =
    anchored.aVariants.size <= anchored.bVariants.size
      ? [anchored.aVariants, anchored.bVariants]
      : [anchored.bVariants, anchored.aVariants];
  if (small.size === 0) return false; // brand+size only: too generic
  if ([...small].every((token) => large.has(token))) return true;
  const shared = [...anchored.aVariants].filter((token) => anchored.bVariants.has(token)).length;
  const union = anchored.aVariants.size + anchored.bVariants.size - shared;
  return union > 0 && shared / union >= 0.75;
}

/**
 * The catalog join for grocery/beauty/pharmacy: the identity words must be the
 * SAME set, not a subset. An extra word is a different line ("Marinated Whole
 * Chicken" is not "Whole Chicken"), and REEA-1898 measured the subset rule
 * merging an Argan oil onto a plain one. Brand-omitted twins are normalised to
 * include their first token, so "Resurfacing Retinol Serum" matches CeraVe's.
 */
export function consumableCatalogJoin(aTitle: string, bTitle: string): boolean {
  const a = consumableTokens(aTitle, false);
  const b = consumableTokens(bTitle, false);
  if (!a || !b) return false;
  const anchored = consumableAnchored(a, b);
  if (!anchored) return false;
  if (anchored.aVariants.size === 0 || anchored.bVariants.size === 0) return false;
  if (anchored.aVariants.size !== anchored.bVariants.size) return false;
  return [...anchored.aVariants].every((token) => anchored.bVariants.has(token));
}

/**
 * REEA-1167 — the merge identity a live listing was grouped under: the
 * canonical field tuple (with the URL-seeded capacity buildGroups applies)
 * plus the REEA-192 accessory class, because an accessory never folds into
 * the device card it fits. Computed only from the listing's own title/url —
 * no bundled data, no extra hop.
 */
export interface ListingIdentity {
  fields: CanonicalFields;
  /** True for the accessory class (case / cover / protector / …). */
  accessory: boolean;
}

export function listingIdentity(title: string, url?: string): ListingIdentity {
  const fields = canonicalFields(title);
  const fromUrl = fields.storage || !url ? "" : storageFromListingUrl(url);
  return {
    fields: fromUrl ? { ...fields, storage: fromUrl } : fields,
    accessory: isAccessoryTitle(title),
  };
}

/** True when two listings belong to the same card under the merge rule. */
export function sameListingIdentity(a: ListingIdentity, b: ListingIdentity): boolean {
  if (!a?.fields || !b?.fields) return false;
  if (a.accessory !== b.accessory) return false;
  return mergeCompatible(a.fields, b.fields);
}

/**
 * REEA-486 AC-6 — the per-listing qualifier that survives the merge. Once
 * several retailer spellings fold onto one card, the words THIS listing
 * carries beyond the card's own title ("Japanese Version", "eSIM") keep each
 * offer distinguishable inside the merged card. Words that already have their
 * own slot on the card ride off instead of forking one merchant's rows:
 * colours (the swatch chips), capacities (they split the tier themselves),
 * grades (the grade badge) and plain marketing restatements (the NOISE
 * class). A qualifier word from LABEL_QUALIFIERS stays visible even though it
 * is NOISE for matching — it restates nothing the shopper must compare.
 * Pure word-set difference on the two verbatim titles: same inputs, same
 * label, every render — Arabic and Latin titles run the identical path.
 */
export function listingLabel(listingTitle: string, cardTitle: string): string {
  const bare = (w: string): string =>
    w.toLowerCase().replace(/^[(\[{“"'‘]+/, "").replace(/[)\]},.;:!؟”"'’]+$/, "");
  const words = (t: string): string[] => t.trim().replace(/\s+/g, " ").split(" ").filter(Boolean);
  const carried = new Set(words(cardTitle).map(bare).filter((w) => w !== ""));
  const kept: string[] = [];
  for (const word of words(listingTitle)) {
    const t = bare(word);
    if (t === "" || carried.has(t)) continue;
    // Pure punctuation ("-", "/") is layout, not information.
    if (!/[\p{L}\p{N}]/u.test(t)) continue;
    if (COLORS.has(t) || COLOR_PREFIXES.has(t)) continue; // swatches own colours
    if (GRADE_WORDS.has(t) || GRADE_LETTERS.has(t) || t === "grade") continue; // the badge chip
    if (STORAGE_RE.test(t) || RAM_QUANTITY_RE.test(t) || RAM_WORDS.has(t)) continue; // tier + RAM restatement
    if (/^(gb|tb|mb)$/i.test(t)) continue; // unit words belong to the size tier
    // Qualifier words read first: they fold out of the identity tuple yet
    // stay the visible label (both scripts), before any restatement filter.
    if (LABEL_QUALIFIERS.has(t) || LABEL_QUALIFIERS.has(normalizeArabicText(t))) {
      kept.push(word.trim());
      continue;
    }
    if (arabicNoise(t) || NOISE.has(t)) continue; // restatements ride off
    kept.push(word.trim());
  }
  // Count-only numbers ("(256" of "256 GB", the "2" of "2 Years") restate
  // slots the card already owns — the label starts and ends on words.
  const numericOnly = (w: string): boolean => /^\p{N}+(?:[.,]\p{N}+)?$/u.test(bare(w));
  while (kept.length > 0 && numericOnly(kept[0])) kept.shift();
  while (kept.length > 0 && numericOnly(kept[kept.length - 1])) kept.pop();
  return axisLabel(kept.join(" "));
}

/**
 * REEA-1147 — the model-family display title for the served results page.
 *
 * A shopper searching an exact model ("samsung galaxy s25 ultra", "fold 7")
 * is comparing THAT model, not one retailer's capacity/colour tier. The
 * canonical key keeps storage as a card discriminator (REEA-254), which on a
 * live panel split one model into one single-retailer card per tier: Xcite
 * carried 256GB, Wibi 512GB, Eureka 1TB, so no card could show two stores.
 * The results-page grouping folds those tier groups into one family card and
 * this helper names it: the member title with capacity, colour, grade, RAM
 * and marketing restatements removed. Every word comes from the fetched
 * retailer title — nothing bundled, nothing invented.
 *
 * The glued Xcite spelling ("512Phone", REEA-1109) is removed too, so a
 * family title never keeps one tier's number. When removal leaves nothing
 * usable the caller falls back to the verbatim shortest title.
 */
export function familyDisplayTitle(listingTitle: string): string {
  const bare = (w: string): string =>
    w.toLowerCase().replace(/^[(\[{“"'‘]+/, "").replace(/[)\]},.;:!؟”"'’]+$/, "");
  const words = (t: string): string[] => t.trim().replace(/\s+/g, " ").split(" ").filter(Boolean);
  const kept: string[] = [];
  for (const word of words(listingTitle)) {
    const t = bare(word);
    if (t === "" || !/[\p{L}\p{N}]/u.test(t)) continue;
    if (STORAGE_RE.test(t) || /^\d{2,4}phone$/.test(t)) continue; // capacity tier / glued tier
    if (RAM_QUANTITY_RE.test(t) || RAM_WORDS.has(t) || /^(gb|tb|mb)$/i.test(t)) continue;
    if (COLORS.has(t) || COLOR_PREFIXES.has(t)) continue;
    if (GRADE_WORDS.has(t) || GRADE_LETTERS.has(t) || t === "grade") continue;
    if (arabicNoise(t) || NOISE.has(t)) continue;
    kept.push(word.trim());
  }
  const numericOnly = (w: string): boolean => /^\p{N}+(?:[.,]\p{N}+)?$/u.test(bare(w));
  while (kept.length > 0 && numericOnly(kept[0])) kept.shift();
  while (kept.length > 0 && numericOnly(kept[kept.length - 1])) kept.pop();
  return kept.join(" ");
}

/**
 * REEA-1147 — the visible capacity qualifier of a listing ("256 GB"), read
 * from the same STORAGE_RE/glued vocabulary as the canonical key. Empty when
 * the title names no capacity. Used only on family cards, where capacity is
 * an offer-row qualifier rather than the card-splitting discriminator.
 */
export function capacityLabelOf(listingTitle: string): string {
  const storage = canonicalFields(listingTitle).storage;
  if (storage === "") return "";
  const m = /^(\d+(?:\.\d+)?)(gb|tb)$/.exec(storage);
  if (!m) return "";
  return `${m[1]} ${m[2].toUpperCase()}`;
}

/** REEA-787 — bundle words: a listing that ships more than the bare device
 *  ("Bundle", "Kit", "Duo") is a different offer, never a restatement —
 *  these keep rows apart inside the tier fold, same role as the qualifier
 *  class below them. */
const BUNDLE_WORDS = new Set(["bundle", "bundles", "combo", "kit", "duo", "trio"]);

/**
 * REEA-787 — the variant-tier fold for retailer-row dedup. Rides listingLabel's
 * existing vocabulary (the same word classes, not a second registry): colour
 * words close into the swatch chips, shelf-code shapes restate the retailer's
 * own prefix, RAM restatements and marketing tails restate what the tier
 * already carries — all of it folds OUT of the key so three spellings of one
 * listing ("256 GB", "256GB", "256 GB - Black") collapse to one row. What
 * survives keeps rows apart: storage tiers (256gb vs 512gb), LABEL_QUALIFIERS
 * ("Japanese Version", "eSIM" — the REEA-486 AC-6 visible-label rule), and
 * bundle words. Deterministic tokenizer pass (canonicalTokens): casing,
 * punctuation and joined-unit spellings ("256 GB" ≡ "256GB") land on the same
 * key in both scripts; same inputs, same fold, every render.
 */
export function dedupVariantKey(label: string): string {
  const tokens = canonicalTokens(label);
  const kept: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (LABEL_QUALIFIERS.has(t) || LABEL_QUALIFIERS.has(normalizeArabicText(t))) {
      kept.push(t);
      continue;
    }
    if (BUNDLE_WORDS.has(t)) {
      kept.push(t);
      continue;
    }
    if (COLORS.has(t) || COLOR_PREFIXES.has(t)) continue; // swatch chips own colours
    if (GRADE_WORDS.has(t) || GRADE_LETTERS.has(t) || t === "grade" || t === "open-box") continue; // the grade badge rides its own key slot
    if (RAM_QUANTITY_RE.test(t) || RAM_WORDS.has(t)) continue; // RAM restatement
    if (/^\d+(?:\.\d+)?(?:gb|tb)$/i.test(t) && RAM_WORDS.has(tokens[i + 1] ?? "")) continue; // "12GB RAM" glued form: the quantity is the RAM restatement
    if (STORAGE_RE.test(t)) {
      kept.push(t);
      continue;
    }
    if (noised(t)) continue; // marketing/connectivity restatements ride off
    if (SHELF_CODE_RE.test(t) || isCodeShape(t)) continue; // retailer's own shelf prefix
    if (/^\p{N}+(?:[.,]\p{N}+)?$/u.test(t)) continue; // bare counts restate the tier
    kept.push(t); // plain words carry tier information ("Max")
  }
  return kept.join(" ");
}

/** Decode the handful of entities retailer listing titles actually ship so
 *  chips print `6.9"` and not the raw `&quot;` tail (REA-674 fix 2). */function decodeListingEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, " ")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCharCode(Number(d)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&amp;/gi, "&");
}

/**
 * REA-674 Rule 1 — the label cap for the rebuilt qualifier chip. Retailer
 * listings pack the variation axes comma-separated ("Chip,48 Space",
 * "Galaxy S25 FE, 6.7-inch, Navy,"); the rebuilt chip never re-embeds a raw
 * comma: fragments join on single spaces. Each fragment is trimmed of
 * whitespace and dangling punctuation at BOTH ends ("Lavender," becomes
 * "Lavender"), whole fragments past the 40-character budget drop from the
 * tail — never a mid-word cut, so what survives ends on a word boundary —
 * and one oversized fragment snaps to its last word boundary inside the
 * budget. Parenthesis groups ("(GTG)", an unclosed "(ENGLISH/ARABIC") read
 * as ordinary axis fragments. Deterministic arithmetic on one string: same
 * input, byte-identical output, the identical path for EN and AR titles —
 * whitespace collapse only, RTL-safe.
 */
function axisLabel(text: string): string {
  const decoded = decodeListingEntities(text).replace(/\s+/g, " ").trim();
  if (decoded === "") return "";
  const trimTail = (s: string): string =>
    s.trim().replace(/^[-–—/:;.,\s]+/, "").replace(/[-–—/:;.,\s]+$/, "");
  const fragments = decoded
    .replace(/[)）]/g, " ")
    .split(/[,(]+/)
    .map((f) => trimTail(f.replace(/\s+/g, " ")))
    .filter((f) => f !== "");
  let label = "";
  for (const frag of fragments) {
    const next = label === "" ? frag : `${label} ${frag}`;
    if (next.length <= 40) {
      label = next;
      continue;
    }
    if (label === "") {
      // Single fragment past the cap: snap to the last word boundary inside
      // it; a lone longer word keeps its whole shape rather than cut mid-way.
      const head = frag.slice(0, 40);
      const cut = head.lastIndexOf(" ");
      label = cut > 0 ? head.slice(0, cut) : head;
    }
    break;
  }
  return label;
}

/** Badge copy for the grade chip: renewed-grade-b → "Renewed Grade B". */
export function gradeBadgeLabel(grade: string): string | null {  if (!grade || grade === "new") return null;
  return grade
    .split("-")
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(" ");
}

/* ---- REEA-1140: one canonical slug per merged SKU ---------------------- */

/**
 * The storage tier a retailer's own listing URL names. Retailer PDP slugs are
 * generated from the listing title, so a live URL like
 * `…/samsung-galaxy-z-fold7-5g-256gb-phone-silver/p` carries the capacity even
 * when the scraped title omits it ("Samsung Galaxy Z Fold7, 5G, 12 GB RAM").
 * The URL is fetched live with the same listing, so this is still query-time
 * retailer evidence — not a bundled alias table. A quantity qualified as RAM
 * ("12-gb-ram") is restated memory, never storage, exactly like the title
 * rule in `computeCanonicalFields`.
 */
export function storageFromListingUrl(url: string): string {
  if (!url) return "";
  const path = url.split(/[?#]/, 1)[0].toLowerCase();
  // 1–4 digits: a 1 TB tier is spelled `1-tb` in several retailer slugs.
  // A slug can name RAM and storage together ("…-12gb-256gb"); RAM quantities
  // are smaller (4–24 GB) and a TB is always storage, so the largest capacity
  // the slug names is the storage tier, never the memory figure.
  let best = "";
  let bestRank = -1;
  for (const match of path.matchAll(/(\d{1,4})[\s_-]?(gb|tb)(?![\s_-]?ram)/g)) {
    const value = Number(match[1]);
    const rank = match[2] === "tb" ? 1_000_000 + value : value;
    if (rank > bestRank) {
      best = `${match[1]}${match[2]}`;
      bestRank = rank;
    }
  }
  return best;
}

function slugifyIdentity(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * REEA-1140 — the canonical SKU slug shared by the results card and the PDP
 * aggregation. It is derived from the MERGE IDENTITY (brand + model line +
 * storage + grade), never from whichever retailer title happened to arrive
 * first: two collections of one SKU therefore land on the same slug even when
 * their member titles (and the shortest-title pick) differ. That is what makes
 * `/product/<slug>` resolvable back to the SAME merged group instead of a
 * different model.
 *
 * Colour is identity only for a tuple with neither model line nor storage
 * (REEA-254: colourways ride inside one device card, so colour must not fork
 * the slug). When the title omits the capacity, the listing URLs the group
 * already carries are the tier evidence — a fold 7 256 GB card stays
 * `…-256gb` instead of flipping to a storage-less slug on a collection whose
 * title only says "12 GB RAM".
 *
 * Pure: same identity + URLs → same slug, every render, both locales.
 *
 * REEA-1162 — the platform slot is part of the slug when the SKU names one:
 * "EA FC 27 PS5" and "EA FC 27 PS4" are two cards and must keep two slugs, so
 * a platform-free slug would collide their productIds. For a SKU whose every
 * live spelling names the platform (the DualSense feed always says PS5) the
 * slug is still a pure function of the fetched identity — same slug every
 * collection — and a spelling that omits the platform resolves through the
 * partial-match fallback (product-identity.ts).
 */
export function productSlugFor(
  fields: CanonicalFields,
  offerUrls: readonly string[] = [],
  fallbackTitle = "",
): string {
  let storage = fields.storage;
  if (!storage) {
    for (const url of offerUrls) {
      const fromUrl = storageFromListingUrl(url);
      if (fromUrl) {
        storage = fromUrl;
        break;
      }
    }
  }
  const parts: string[] = [];
  if (fields.brand) parts.push(fields.brand);
  if (fields.modelLine) parts.push(fields.modelLine);
  if (fields.platform) parts.push(fields.platform);
  if (storage) parts.push(storage);
  if (fields.grade && fields.grade !== "new") parts.push(fields.grade);
  if (!fields.modelLine && !storage && fields.color) parts.push(fields.color);
  const slug = slugifyIdentity(parts.join(" "));
  return slug || slugifyIdentity(fallbackTitle);
}

/* ---------------------------------------------------------------------------
 * REEA-1178 — one card per productId: the collision pass.
 *
 * Root cause of the duplicate cards on `/results?q=iphone%2017%20pro` (10
 * cards for 8 productIds on `fb1747d2`): a "+ Wireless Charger" bundle is
 * ACCESSORY-classed (the REEA-192 class gate sees "charger"), so it forms its
 * own group — but the slug is built from the canonical tuple only, and the
 * bundle's tuple IS the base phone's (brand apple / iphone 17 pro / 256gb).
 * Two groups, one productId: the same phone painted twice at two prices.
 *
 * The class gate is part of identity, so the slug must be too. When two groups
 * collide, the DEVICE-class group keeps the plain slug (that is the product
 * the shopper searched for) and each accessory-class group takes its own
 * deterministic class suffix — "bundle" when its own titles or listing URLs
 * say so (Wibi serves `bundle-offer-apple-iphone-17-pro-…`), else
 * "accessory". A further collision between two same-class groups gets a
 * stable ordinal ordered by their own titles, so the same fetched set always
 * produces the same ids.
 * ------------------------------------------------------------------------- */

/** The class suffix that separates an accessory-classed group from the device
 *  card it shares a canonical tuple with. Reads the REEA-787 BUNDLE_WORDS
 *  vocabulary above (titles AND listing URLs — Wibi spells the bundle in the
 *  URL: `/products/bundle-offer-…`). */
export function identityClassToken(
  titles: readonly string[],
  urls: readonly string[] = [],
): string {
  const tokens = [...titles, ...urls].flatMap((text) => canonicalTokens(text));
  return tokens.some((t) => BUNDLE_WORDS.has(t)) ? "bundle" : "accessory";
}

export interface GroupSlugInput {
  /** The base slug the group's canonical tuple produces. */
  slug: string;
  /** REEA-192 class of the group (accessory titles never fold into a device). */
  accessory: boolean;
  /** The group's own member titles and listing URLs — its live evidence. */
  titles: readonly string[];
  urls: readonly string[];
}

/**
 * REEA-1178 AC1 — the served payload's productIds, guaranteed pairwise
 * distinct: the device-class group wins a contested slug, accessory groups
 * are disambiguated from their own evidence, and any residual tie (two
 * bundles of one SKU) breaks on a stable ordinal. Pure and deterministic on
 * the fetched set — no ids leave the payload, nothing is bundled.
 */
export function uniqueGroupSlugs(groups: readonly GroupSlugInput[]): string[] {
  const out: string[] = groups.map(() => "");
  const taken = new Set<string>();
  const order = groups
    .map((group, index) => ({ group, index }))
    .sort(
      (a, b) =>
        Number(a.group.accessory) - Number(b.group.accessory) ||
        a.group.titles.slice().sort().join("|").localeCompare(b.group.titles.slice().sort().join("|")) ||
        a.index - b.index,
    );
  for (const { group, index } of order) {
    const base = group.slug || `live-${index}`;
    let slug = base;
    if (taken.has(slug)) {
      const cls = identityClassToken(group.titles, group.urls);
      slug = `${base}-${cls}`;
      let ordinal = 2;
      while (taken.has(slug)) slug = `${base}-${cls}-${ordinal++}`;
    }
    taken.add(slug);
    out[index] = slug;
  }
  return out;
}

