/**
 * REEA-836 — display-side title hygiene for marketplace-sourced listing
 * titles. Retailer feeds chain seller boilerplate onto the product name
 * ("Apple iPhone 17 Pro 6.3-inch A3256 | Tax Paid But "eSIM Only" eSIM +
 * eSIM (8 or more, max 2 at a time) Unlocked, 512GB"), and the merged card's
 * canonical title can be exactly such a raw feed string. This module cleans
 * the string AT RENDER TIME only — pure function, no adapter change, no
 * stored data, no effect on ranking/matching inputs (company data policy:
 * the offer feed stays live-at-query-time; this is presentation).
 *
 * Contract:
 *  - deterministic and script-agnostic (EN + AR titles run the same rules);
 *  - a title with no detectable boilerplate comes back byte-identical
 *    (whitespace collapse does not count as a change — AC6);
 *  - brand + model + storage are never lost (AC2): when a dropped
 *    boilerplate clause was carrying the only storage token, the token is
 *    re-attached to the cleaned head;
 *  - the caller renders the ORIGINAL string beside the cleaned one (tooltip /
 *    disclosure in ProductResultCard) — transparency, not data loss (AC3).
 */

/** Phrases that mark a clause as seller promo/boilerplate rather than
 *  product identity. Evidence-driven, kept deliberately small: the strings
 *  observed in live probes (REEA-830 brief) plus the warranty/gift class the
 *  matching layer already treats as marketing restatement. Arabic markers
 *  cover the same classes (warranty / tax / gift / free) so AR titles get the
 *  identical cleanup. */
const PROMO_PHRASE_RES: RegExp[] = [
  /tax[\s-]*paid/gi,
  /\bwith\s+face\s+id\b/gi,
  /\be-?sim\s+only\b/gi,
  /\bfactory[\s-]*unlocked\b/gi,
  /\bunlocked\b/gi,
  /\bwarrant(?:y|ies)\b/gi,
  // Arabic markers: JS \b is Latin-word-boundary only ([A-Za-z0-9_]), so the
  // Arabic class needs explicit Unicode-letter lookarounds to match at all.
  /(?<![\p{L}\p{N}\p{M}])ضمان(?![\p{L}\p{N}\p{M}])/gu,
  /(?<![\p{L}\p{N}\p{M}])ضريبة(?![\p{L}\p{N}\p{M}])/gu,
  /(?<![\p{L}\p{N}\p{M}])هدية(?![\p{L}\p{N}\p{M}])/gu,
  /(?<![\p{L}\p{N}\p{M}])مجاناً?(?![\p{L}\p{N}\p{M}])/gu,
  /(?<![\p{L}\p{N}\p{M}])شحن\s+مجاني(?![\p{L}\p{N}\p{M}])/gu,
];

/** A clause is boilerplate when it reads as a quantity/ promo rule rather
 *  than a product attribute ("(8 or more, max 2 at a time)", "Tax Paid …"). */
const PROMO_CLAUSE_RE =
  /(?:tax[\s-]*paid|with\s+face\s+id|e-?sim\s+only|\bunlocked\b|warrant(?:y|ies)|\b\d+\s+or\s+more\b|\bat\s+a\s+time\b|\bmax(?:imum)?\s*\d+\b|ضمان|ضريبة|هدية|مجانا)/i;

const STORAGE_TOKEN_CAPTURE_RE = /\b(\d+(?:\.\d+)?)\s?(gb|tb)\b/gi;
const STORAGE_DETECT_RE = /\b\d+(?:\.\d+)?\s?(?:gb|tb)\b/i;
/** Promo parenthetical groups ("(8 or more, max 2 at a time)") drop whole —
 *  unless they carry a capacity ("(256 GB)" is an attribute, never chrome). */
const PAREN_GROUP_RE = /\(([^()]*)\)/g;
/** Dangling connector words left behind after a phrase scrub, trimmed from
 *  the string edges only ("… Unlocked, 512GB" → "… 512GB", "But eSIM" edges). */
const EDGE_FILLER_RE =
  /^(?:[,;:.\-–—|+\s]|but\b|only\b|and\b|with\b|و(?![\p{L}]))+|(?:[,;:.\-–—|+\s])+$/giu;

function scrubClauses(segment: string): string {
  let t = segment;
  // Promo parentheticals drop with their contents; a group that carries a
  // capacity ("(256 GB)") is an attribute restatement and stays.
  t = t.replace(PAREN_GROUP_RE, (group, inner: string) =>
    PROMO_CLAUSE_RE.test(inner) && !STORAGE_DETECT_RE.test(inner) ? " " : group,
  );
  for (const re of PROMO_PHRASE_RES) t = t.replace(re, " ");
  return t
    .replace(/\s+/g, " ")
    .replace(/\s+([,;:])/g, "$1")
    .replace(EDGE_FILLER_RE, "")
    .trim();
}

/**
 * Clean one retailer listing title for display. Pipes are treated as clause
 * separators: the head clause is always kept (it names the product), each
 * tail clause survives only when it is not boilerplate, and storage tokens
 * stranded inside dropped clauses are re-attached so the cleaned title keeps
 * brand + model + storage (REEA-836 AC1/AC2). Pure: same input, same output.
 */
export function cleanDisplayTitle(raw: string): string {
  const input = raw.trim();
  if (input === "") return raw;
  const segments = input.split("|");
  if (segments.length === 1 && !PROMO_CLAUSE_RE.test(input) && !PAREN_GROUP_RE.test(input)) {
    // AC6 fast path: nothing detectable to clean — the title renders as-is.
    return raw;
  }
  const head = scrubClauses(segments[0]);
  const kept: string[] = [];
  if (head !== "") kept.push(head);
  const recoveredStorage: string[] = [];
  for (const segment of segments.slice(1)) {
    const trimmed = segment.trim();
    if (trimmed === "") continue;
    if (PROMO_CLAUSE_RE.test(trimmed)) {
      // Boilerplate clause: dropped — but harvest the storage tier it was
      // carrying ("… Unlocked, 512GB") so no product attribute is lost.
      for (const m of trimmed.matchAll(STORAGE_TOKEN_CAPTURE_RE)) {
        recoveredStorage.push(`${m[1]}${m[2].toUpperCase()}`);
      }
      continue;
    }
    const scrubbed = scrubClauses(trimmed);
    if (scrubbed !== "") kept.push(scrubbed);
  }
  let title = kept.join(" ").replace(/\s+/g, " ").trim();
  if (
    recoveredStorage.length > 0 &&
    !STORAGE_DETECT_RE.test(title)
  ) {
    title = `${title} ${recoveredStorage[0]}`.trim();
  }
  return title === "" ? raw : title;
}

/**
 * Whether the cleanup actually rewrote this title beyond whitespace
 * normalization — drives the "original title" affordance (REEA-836 AC3):
 * pure-whitespace differences never count, so a clean title renders with no
 * disclosure at all (AC6).
 */
export function displayTitleChanged(raw: string, cleaned: string): boolean {
  return cleaned !== raw.trim().replace(/\s+/g, " ");
}

/** A spec token that is worth keeping as the ONE key spec on a card: a
 *  capacity/size measurement in EN or AR. Deliberately narrow — a bare model
 *  number ("iPhone 17") is identity, not a spec. */
const KEY_SPEC_RE =
  /(\d+(?:[.,]\d+)?\s?(?:GB|TB|inch|in|cm|mm|ml|L|kg|g|بوصة|جيجا|تيرا|لتر|كجم|مل|"|″))/i;

/** The first capacity/size token in a string, or null. */
function firstKeySpec(value: string): string | null {
  const match = value.match(KEY_SPEC_RE);
  return match ? match[1].replace(/\s+/g, " ").trim() : null;
}

/** Words that mark a trailing clause as a spec dump rather than identity:
 *  a measurement, a connectivity/display token, a colour, or a class noun.
 *  A quote/apostrophe only counts when a digit precedes it ("6.9"", not
 *  "Men's"). Kept in sync with the spec vocabulary the cards already print. */
const SPEC_TAIL_RE =
  /\d\s?["'″]|\/|\b\d+k\b|\b\d+p\b|\b(?:gb|tb|mb|kb|ghz|mhz|hz|mp|mah|w|kw|v|inch|in|cm|mm|ml|l|kg|g|pcs|pack|ram|rom|oled|led|lcd|uhd|hd|fhd|qhd|wi-?fi|bluetooth|5g|4g|3g|lte|nfc|gps|usb|type-?c|lightning|android|ios|windows|macos|mobile|smartphone|phone|laptop|tablet|tv|monitor|camera|printer|headphone|earbud|speaker|watch|air\s*conditioner|refrigerator|washing\s*machine|vacuum|kitchen|black|white|silver|grey|gray|gold|blue|red|green|pink|purple|violet|cobalt|titanium|beige|brown|orange|yellow|navy|midnight|starlight|graphite|natural|teal|maroon|cream|ivory)\b|جيجا|تيرا|بوصة|لتر|كجم|مل|أسود|أبيض|فضي|رمادي|ذهبي|أزرق|أحمر|أخضر|وردي|بنفسجي|أرجواني|تيتانيوم|بيج|بني|برتقالي|أصفر|كحلي|كريمي/i;

/** Whether a clause reads as a spec dump, not the product's identity. */
function isSpecTail(value: string): boolean {
  return SPEC_TAIL_RE.test(value);
}

const STORAGE_TOKEN_RE = /(\d+(?:[.,]\d+)?)\s?(GB|TB)\b/gi;
const UNIT_OR_CONNECTIVITY_RE =
  /^(?:gb|tb|inch|in|cm|mm|ml|l|kg|g|hz|ghz|mhz|w|kw|v|mp|mah|pcs|pack|ram|rom|oled|led|lcd|uhd|hd|fhd|qhd|5g|4g|3g|lte|nfc|gps|usb|type-?c|lightning|wi-?fi|bluetooth|esim|phone|smartphone|mobile|laptop|tablet|tv|monitor|camera|printer|headphone|earbud|speaker|watch|vacuum|kitchen)$/i;
/** Only a measurement unit makes a preceding number a spec; a connectivity
 *  token does not ("Redmi Note 13 4G" keeps its model number). */
const MEASUREMENT_UNIT_RE = /^(?:gb|tb|inch|in|cm|mm|ml|l|kg|g|hz|ghz|mhz|w|kw|v|mp|mah|pcs|pack)$/i;
const COLOUR_RE =
  /^(?:black|white|silver|grey|gray|gold|blue|red|green|pink|purple|violet|cobalt|titanium|beige|brown|orange|yellow|navy|midnight|starlight|graphite|natural|teal|maroon|cream|ivory|desert)$/i;

/** Whether the token at `i` starts the attribute list, not the model name. */
function isModelBoundarySpec(tokens: string[], i: number): boolean {
  const token = tokens[i].replace(/[,;:]+$/, "");
  if (UNIT_OR_CONNECTIVITY_RE.test(token) || COLOUR_RE.test(token)) return true;
  if (/^\d+(?:\.\d+)?["'″]$/.test(token)) return true;
  return (
    /^\d+(?:\.\d+)?$/.test(token) &&
    i + 1 < tokens.length &&
    MEASUREMENT_UNIT_RE.test(tokens[i + 1].replace(/[,;:]+$/, ""))
  );
}

/**
 * A space-separated attribute list ("Apple iPhone 17 Pro 256 GB 12 GB RAM
 * 6.3 inch ESIM") is the third feed shape. Keep the model tokens before the
 * first attribute and the LARGEST capacity token (so 512 GB storage wins over
 * 12 GB RAM), and drop the rest. Returns the input unchanged when there is no
 * capacity token or the model would be shorter than two words.
 */
function stripToModelAndStorage(value: string): string {
  const matches = [...value.matchAll(STORAGE_TOKEN_RE)];
  if (matches.length === 0) return value;
  let best: RegExpExecArray | null = null;
  let bestGb = -1;
  for (const match of matches) {
    const amount = Number(match[1].replace(",", "."));
    const gb = /tb/i.test(match[2]) ? amount * 1024 : amount;
    if (gb > bestGb) {
      bestGb = gb;
      best = match;
    }
  }
  if (!best || best.index === undefined) return value;
  const prefixRaw = value
    .slice(0, best.index)
    .replace(/[\s,;:\-–—]+$/, "")
    .trim();
  if (prefixRaw === "") return value;
  const tokens = prefixRaw.split(/\s+/);
  let cut = tokens.length;
  for (let i = 0; i < tokens.length; i += 1) {
    if (isModelBoundarySpec(tokens, i)) {
      cut = i;
      break;
    }
  }
  const prefix = tokens.slice(0, cut).join(" ").replace(/[\s,;:\-–—]+$/, "").trim();
  if (prefix.split(/\s+/).length < 2) return value;
  return `${prefix} ${best[0]}`;
}

/**
 * Clean a card title down to brand + model + at most ONE key spec.
 *
 * Marketplace feeds put the product name first and then a long attribute
 * chain ("Samsung Galaxy S26 Ultra - 256 GB / 6.9" Quad HD+ / Wi-Fi / 5G /
 * Cobalt Violet - Mobile"). That chain is useful on the product page but it
 * makes a card unreadable and shifts the two-line title clamp. This keeps the
 * identity head, drops the attribute chain, and re-attaches the first
 * capacity/size token when the head has none, so a card still tells the
 * shopper which variant it is. Pure and presentation-only; `cleanDisplayTitle`
 * stays the promo scrubber used for alt text and stored data.
 */
export function displayCardTitle(raw: string): string {
  const cleaned = cleanDisplayTitle(raw);
  if (cleaned === "") return raw;
  let head = cleaned;
  let removed = "";

  // A spaced dash often introduces the spec chain (or a trailing class noun).
  const dashParts = cleaned.split(/\s+[-–—]\s+/);
  if (dashParts.length > 1) {
    const candidate = dashParts[0].trim();
    const tail = dashParts.slice(1).join(" - ").trim();
    const hasModel = /\d/.test(candidate) || candidate.split(/\s+/).length >= 2;
    if (candidate.length >= 3 && hasModel && isSpecTail(tail)) {
      head = candidate;
      removed = tail;
    }
  }

  // A slash-separated attribute list is the other common shape.
  const slashParts = head.split(/\s*\/\s*/);
  if (slashParts.length > 1) {
    const candidate = slashParts[0].trim();
    const tail = slashParts.slice(1).join(" / ").trim();
    const hasModel = /\d/.test(candidate) || candidate.split(/\s+/).length >= 2;
    if (candidate.length >= 3 && hasModel && isSpecTail(tail)) {
      head = candidate;
      removed = `${removed} ${tail}`.trim();
    }
  }

  head = head.replace(/\s+/g, " ").trim();
  if (head === "") return cleaned;

  // A space-separated attribute list ("Apple iPhone 17 Pro 256 GB 12 GB RAM
  // 6.3 inch ESIM") has no dash or slash to split on. Keep the model and the
  // largest capacity token, drop the rest. Parenthesised capacity is already a
  // deliberate part of the identity, so it is left alone.
  if (!head.includes("(")) head = stripToModelAndStorage(head);

  // Keep one key spec only when the identity head carries none. This is what
  // turns "Samsung Galaxy S26 Ultra" into "Samsung Galaxy S26 Ultra 256 GB"
  // instead of appending every attribute in the dump.
  if (firstKeySpec(head) === null) {
    const spec = firstKeySpec(removed) ?? firstKeySpec(cleaned);
    if (spec !== null && !head.toLowerCase().includes(spec.toLowerCase())) {
      head = `${head} ${spec}`.trim();
    }
  }
  return head;
}
