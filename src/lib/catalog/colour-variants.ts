/**
 * One card per colour family (REEA-1913).
 *
 * A model plus a storage is one shopper product; its colours are variants of
 * that product, chosen on the product page. The catalog keeps them as separate
 * product rows (`family_id` / `family_key` / `axes.colour`), and every listing
 * that paints those rows groups them here, BEFORE it filters, counts or
 * paginates: a shelf that showed eleven near-identical colour cards also
 * counted eleven, so the header, the pages and the chips all lied.
 *
 * The key is the title's model line plus the sellable axes the shopper picks
 * separately — storage, capacity, pack, RAM, bundle/condition — with the
 * colour left out. `family_id` is deliberately NOT a hard key: the matcher
 * leaves it null on many rows (the cheapest colour in the review's iPhone
 * sample is one), and it mints several heads for one family. The title's model
 * tokens are the family identity; two rows that disagree on them never group,
 * which is the guard against the families that span departments or models
 * (`huawei|watch` holding a GT6 and a Fit 4).
 *
 * A missing screen size is a wildcard ("6.3in" and "" are the same phone); two
 * different stated sizes never group (a 41 mm and a 46 mm watch).
 *
 * Pure: no clock, no database. The caller owns the rows and the ranking.
 */
import {
  canonicalFields,
  canonicalTokens,
  isColourToken,
  isKnownBrand,
} from "@/lib/ingest/canonical-product";
import { departmentOf } from "@/lib/departments";
import { matchableTitle } from "@/lib/match/normalize";
import { normalizeStorage } from "@/lib/product/variant-options";
import { transmittersOf } from "@/lib/match/variant";

export interface ColourVariantRow {
  id: string;
  /** The title the catalog holds (English), the family identity's source. */
  titleEn: string;
  familyKey?: string | null;
  /** The product's structured axes, when the catalog resolved them. */
  axes?: Record<string, string | boolean> | null;
  categorySlug?: string | null;
  /** The catalog department the row is placed in, when the caller knows it. */
  department?: string | null;
  /** The row's headline total in KWD (the cheapest fresh in-stock offer). */
  price: number;
}

export interface ColourGroup<T extends ColourVariantRow> {
  /** The cheapest member: the card's price and the page it opens. */
  lead: T;
  members: T[];
  /** Distinct colours the group carries, in first-seen order. */
  colours: string[];
}

interface Prepared {
  /** The title's model identity: the model line, or the model words before a
   *  generic head noun ("watch", "tv") when the model line collapsed to one. */
  modelSignature: string;
  platform: string;
  variantKey: string;
  department: string;
  screen: string;
  ram: string;
  colour: string;
}

/** Words that name a product class, not a model. A model line that is only one
 *  of these cannot tell two models apart, so the words before it are read. */
const GENERIC_MODEL = new Set([
  "watch", "phone", "smartphone", "mobile", "tablet", "tv", "television",
  "laptop", "notebook", "camera", "printer", "monitor", "router", "speaker",
  "headphones", "earbuds", "earphone", "case", "cover", "rice", "console",
  "controller", "projector", "vacuum", "refrigerator", "fridge", "washer",
  "washing", "machine", "oven", "microwave", "blender", "fryer", "fan",
  "conditioner", "heater", "kettle", "iron", "toaster", "dishwasher", "dryer",
  "smart", "inch",
]);

const NOISE_MODEL_TOKENS = new Set([
  "smart", "inch", "inches", "esim", "sim", "nano", "physical", "dual", "5g",
  "4g", "lte", "cellular", "wifi", "bluetooth", "ram", "new", "original",
  "sealed", "version", "international", "global", "middle", "east", "us",
  "usa", "american", "japanese", "japan", "hk", "vr", "bionic", "chip",
  "mah", "with", "and", "the", "for",
]);

function tokensOf(text: string): string[] {
  return text
    .toLowerCase()
    .split(/\s+/)
    .map((token) => token.trim())
    .filter(Boolean);
}

function isSizeToken(token: string): boolean {
  return (
    /^\d+(?:\.\d+)?(?:mm|cm|in|inch|inches|kg|g|l|ml|tb|gb)$/.test(token) ||
    /^\d+\.\d+$/.test(token)
  );
}

/** Model words only: drop brand, colour, size, unit, connectivity and region
 *  noise. Numbers under 1000 stay (17, 4); battery/weight figures do not. */
function modelTokensOf(tokens: readonly string[]): string[] {
  return tokens.filter((token) => {
    if (token === "") return false;
    if (isColourToken(token) || isSizeToken(token)) return false;
    if (NOISE_MODEL_TOKENS.has(token) || isKnownBrand(token)) return false;
    if (/^\d+$/.test(token) && Number(token) >= 1000) return false;
    return true;
  });
}

/**
 * The title's model identity. A real model line ("iphone17 pro", "galaxy a56")
 * is the signature. When the model line collapsed to a generic class word
 * ("watch"), the words before that word are read ("GT6"), because "watch"
 * alone would merge a GT6 with a Fit 4.
 */
export function modelSignatureOf(title: string): string {
  // REEA-1930 — read the title through the bilingual fold the matcher uses:
  // an Arabic colour adjective ("فضية" → silver) must leave the signature,
  // exactly like "… Silver" in a Latin title.
  const folded = matchableTitle(title);
  const fields = canonicalFields(folded);
  const lineTokens = tokensOf(fields.modelLine);
  const line =
    lineTokens.length > 1 || (lineTokens.length === 1 && !GENERIC_MODEL.has(lineTokens[0]))
      ? lineTokens
      : [];
  if (line.length > 0) return line.join(" ");
  const tokens = canonicalTokens(folded);
  const generic = tokens.findIndex((token) => GENERIC_MODEL.has(token));
  if (generic > 0) {
    const before = modelTokensOf(tokens.slice(0, generic));
    if (before.length > 0) return before.join(" ");
  }
  if (generic >= 0) {
    const after = modelTokensOf(tokens.slice(generic + 1));
    if (after.length > 0) return after.slice(0, 2).join(" ");
  }
  return "";
}


function axisText(
  axes: Record<string, string | boolean> | null | undefined,
  key: string,
): string {
  const value = axes?.[key];
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

/** "12GB RAM" is the memory, not the storage: keep it a separate card axis. */
function ramOf(title: string): string {
  const match = title.match(/\b(\d+)\s*gb\s*ram\b/i);
  return match ? `${match[1]}gb` : "";
}

function preparedOf(row: ColourVariantRow): Prepared {
  const fields = canonicalFields(matchableTitle(row.titleEn));
  const storage =
    normalizeStorage(fields.storage) ?? normalizeStorage(axisText(row.axes, "storage")) ?? "";
  const capacity = fields.capacity || axisText(row.axes, "capacity");
  const pack = axisText(row.axes, "pack");
  const bundle = row.axes?.bundle === true ? "bundle" : "single";
  const ram = ramOf(row.titleEn);
  // The transmitter count of a mic kit is a sellable unit, not a colourway:
  // the 1 TX + 1 RX kit and the 2 TX + 1 RX + charging case kit print one
  // model line, so the card must not fold them into one. The title is read
  // first, so a row whose stored evidence predates the axis still groups
  // with the rows that state the same count.
  const transmitters = transmittersOf(row.titleEn) || axisText(row.axes, "transmitters");
  return {
    modelSignature: modelSignatureOf(row.titleEn),
    platform: fields.platform,
    variantKey: [storage, capacity, pack, bundle, fields.grade, transmitters].join("|"),
    department: row.department || departmentOf(row.categorySlug),
    screen: axisText(row.axes, "screen"),
    ram,
    colour: fields.color || axisText(row.axes, "colour"),
  };
}

function canJoin(
  group: {
    modelSignature: string;
    platform: string;
    variantKey: string;
    department: string;
    screens: Set<string>;
    rams: Set<string>;
  },
  next: Prepared,
): boolean {
  if (next.modelSignature === "" || next.modelSignature !== group.modelSignature) return false;
  if (next.platform !== group.platform) return false;
  if (next.variantKey !== group.variantKey) return false;
  if (next.department !== group.department) return false;
  // A stated screen size must agree; an unstated one is a wildcard, because
  // the same phone appears with and without its display size in the title.
  if (next.screen !== "" && group.screens.size > 0 && !group.screens.has(next.screen)) {
    return false;
  }
  // RAM is a separate card only when both rows state it and disagree; a title
  // that omits it is the same SKU (the "12GB RAM" spelling beside a plain one).
  if (next.ram !== "" && group.rams.size > 0 && !group.rams.has(next.ram)) {
    return false;
  }
  return true;
}

/**
 * Group the rows that differ only by colour. Every row is returned in exactly
 * one group (singletons included), in first-occurrence order, so the caller's
 * own ranking order survives; the group's lead is its cheapest member.
 */
export function groupColourVariants<T extends ColourVariantRow>(
  rows: readonly T[],
): ColourGroup<T>[] {
  const groups: Array<{
    lead: T;
    members: T[];
    colours: string[];
    screens: Set<string>;
    rams: Set<string>;
    modelSignature: string;
    platform: string;
    variantKey: string;
    department: string;
  }> = [];
  for (const row of rows) {
    const prepared = preparedOf(row);
    if (prepared.modelSignature === "") {
      groups.push({
        lead: row,
        members: [row],
        colours: prepared.colour ? [prepared.colour] : [],
        screens: new Set(prepared.screen ? [prepared.screen] : []),
        rams: new Set(prepared.ram ? [prepared.ram] : []),
        modelSignature: prepared.modelSignature,
        platform: prepared.platform,
        variantKey: prepared.variantKey,
        department: prepared.department,
      });
      continue;
    }
    const target = groups.find((group) => canJoin(group, prepared));
    if (!target) {
      groups.push({
        lead: row,
        members: [row],
        colours: prepared.colour ? [prepared.colour] : [],
        screens: new Set(prepared.screen ? [prepared.screen] : []),
        rams: new Set(prepared.ram ? [prepared.ram] : []),
        modelSignature: prepared.modelSignature,
        platform: prepared.platform,
        variantKey: prepared.variantKey,
        department: prepared.department,
      });
      continue;
    }
    target.members.push(row);
    if (prepared.screen !== "") target.screens.add(prepared.screen);
    if (prepared.ram !== "") target.rams.add(prepared.ram);
    if (prepared.colour !== "" && !target.colours.includes(prepared.colour)) {
      target.colours.push(prepared.colour);
    }
    // The cheapest member leads; the id is the deterministic tiebreak so a
    // batch boundary cannot move between requests.
    if (row.price < target.lead.price || (row.price === target.lead.price && row.id < target.lead.id)) {
      target.lead = row;
    }
  }
  return groups.map((group) => ({
    lead: group.lead,
    members: group.members,
    colours: group.colours,
  }));
}

/** "4 colours" / "4 ألوان", only when the group actually carries more than one. */
export function colourCountOf(group: ColourGroup<ColourVariantRow>): number | undefined {
  return group.colours.length > 1 ? group.colours.length : undefined;
}
