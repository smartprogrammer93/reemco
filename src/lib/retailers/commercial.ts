/**
 * Delivery, payment and warranty facts a retailer states in its own copy.
 *
 * Every ingester reads these from the retailer's published text (description,
 * tags, structured attributes). When the retailer says nothing the field stays
 * absent or `unknown`; the catalog never guesses a fee or a warranty.
 */
import { kwd3, type WarrantyType } from "@/lib/retailers/types";

export interface CommercialFacts {
  deliveryFeeKwd?: string;
  deliveryEta?: string;
  paymentMethods?: string[];
  warrantyType: WarrantyType;
}

const PAYMENT_PATTERNS: [string, RegExp][] = [
  ["knet", /\bknet\b|كي\s*نت/i],
  ["apple_pay", /apple\s*pay|أبل\s*باي|آبل\s*باي/i],
  ["tabby", /\btabby\b|تابي/i],
  ["tamara", /\btamara\b|تمارا/i],
  ["cod", /cash\s*on\s*delivery|\bcod\b|الدفع\s*عند\s*الاستلام/i],
  ["card", /\bvisa\b|\bmastercard\b|credit\s*card|debit\s*card|بطاقة/i],
];

const WORD_NUMBERS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
};

const NUMBER_WORD = "one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve";
const DAY_WORD = "days?|يوم|أيام";

function toNumber(token: string): number | null {
  const lower = token.toLowerCase();
  if (WORD_NUMBERS[lower] !== undefined) return WORD_NUMBERS[lower];
  const value = Number.parseInt(token, 10);
  return Number.isFinite(value) ? value : null;
}

function deliveryOf(text: string): { feeKwd?: string; eta?: string } {
  const feeMatch =
    /(?:delivery|shipping).{0,40}?(?:kd|kwd)\s*(\d+(?:\.\d{1,3})?)/i.exec(text) ??
    /(?:kd|kwd)\s*(\d+(?:\.\d{1,3})?)\s*(?:for\s*)?(?:delivery|shipping)/i.exec(text);
  const free = /free\s+(?:delivery|shipping)|توصيل\s*مجاني/i.test(text);
  let feeKwd: string | undefined;
  if (free) feeKwd = "0.000";
  else if (feeMatch) {
    try {
      feeKwd = kwd3(feeMatch[1]);
    } catch {
      feeKwd = undefined;
    }
  }

  let etaDays: number | undefined;
  const range = new RegExp(
    `(${NUMBER_WORD}|\\d+)\\s*(?:-|–|to|إلى)\\s*(${NUMBER_WORD}|\\d+)\\s*(?:working\\s*)?(?:${DAY_WORD})`,
    "i",
  ).exec(text);
  if (range) {
    const from = toNumber(range[1]);
    const to = toNumber(range[2]);
    if (from !== null && to !== null) etaDays = Math.max(from, to);
  }
  if (etaDays === undefined) {
    const within = new RegExp(`(?:within|خلال)\\s*(${NUMBER_WORD}|\\d+)\\s*(?:working\\s*)?(?:${DAY_WORD})`, "i").exec(text);
    if (within) etaDays = toNumber(within[1]) ?? undefined;
  }
  if (etaDays === undefined && /next[- ]day|اليوم\s*التالي/i.test(text)) etaDays = 1;
  if (etaDays === undefined && /same[- ]day|نفس\s*اليوم/i.test(text)) etaDays = 0;

  return {
    ...(feeKwd ? { feeKwd } : {}),
    ...(etaDays !== undefined ? { eta: `${etaDays} day${etaDays === 1 ? "" : "s"}` } : {}),
  };
}

function warrantyOf(text: string): WarrantyType {
  if (/grey\s*import|parallel\s*import|موازي/i.test(text)) return "grey_import";
  if (/international(?:\s+warranty)?|ضمان\s*دولي/i.test(text)) return "international";
  if (/official(?:\s+(?:agent|dealer|warranty))?|ضمان\s*الوكيل|وكيل/i.test(text)) return "official";
  return "unknown";
}

/** Read the commercial facts a retailer states in one block of its own text. */
export function commercialFacts(...parts: (string | undefined)[]): CommercialFacts {
  const text = parts.filter(Boolean).join(" ");
  const delivery = deliveryOf(text);
  const methods = new Set<string>();
  for (const [method, pattern] of PAYMENT_PATTERNS) {
    if (pattern.test(text)) methods.add(method);
  }
  return {
    ...(delivery.feeKwd ? { deliveryFeeKwd: delivery.feeKwd } : {}),
    ...(delivery.eta ? { deliveryEta: delivery.eta } : {}),
    ...(methods.size ? { paymentMethods: [...methods] } : {}),
    warrantyType: warrantyOf(text),
  };
}
