/**
 * Catalog variant tokens → shopper labels (plan D3.3 item 7).
 *
 * Colour and audience values arrive as the catalog's own tokens ("black",
 * "men") and sometimes carry a variant id suffix ("Starlight8") or are raw
 * variant codes ("Mydq3ae"). An Arabic shopper reads a colour in Arabic; an
 * English shopper sees the token capitalised. A token that is not a known
 * colour is a code, not a colour: the facet drops it rather than printing
 * gibberish in either language.
 */
import type { Locale } from "@/lib/i18n";

const COLOUR_AR: Record<string, string> = {
  black: "أسود",
  white: "أبيض",
  silver: "فضي",
  grey: "رمادي",
  gray: "رمادي",
  gold: "ذهبي",
  blue: "أزرق",
  red: "أحمر",
  green: "أخضر",
  purple: "أرجواني",
  pink: "وردي",
  beige: "بيج",
  titanium: "تيتانيوم",
  graphite: "جرافيت",
  midnight: "منتصف الليل",
  starlight: "ستارلايت",
  orange: "برتقالي",
  mint: "نعناعي",
  brown: "بني",
  yellow: "أصفر",
  navy: "كحلي",
  rose: "وردي داكن",
  champagne: "شامبانيا",
  bronze: "برونزي",
  cream: "كريمي",
  clear: "شفاف",
  glacier: "جليدي",
  burgundy: "عنابي",
  night: "ليلي",
  teal: "أزرق مخضر",
  desert: "صحراوي",
  ultramarine: "أزرق فاقع",
  lavender: "لافندر",
  sand: "رملي",
  plum: "برقوقي",
  coral: "مرجاني",
  natural: "طبيعي",
  sage: "مريمية",
  charcoal: "فحمي",
  ivory: "عاجي",
  maroon: "كستنائي",
  turquoise: "فيروزي",
  cyan: "سماوي فاتح",
  magenta: "أرجواني",
  olive: "زيتوني",
  lime: "ليموني",
  indigo: "نيلي",
  violet: "بنفسجي",
  peach: "خوخي",
  apricot: "مشمشي",
  copper: "نحاسي",
  slate: "أردوازي",
  space: "فضائي",
  jet: "أسود حالك",
  bone: "عظمي",
  taupe: "بني رمادي",
  terracotta: "طيني",
  mustard: "خردلي",
  emerald: "زمردي",
  sapphire: "ياقوتي",
  ruby: "ياقوتي أحمر",
  amber: "عنبري",
  khaki: "كاكي",
  denim: "جينز",
  sky: "سماوي",
  cyan2: "سماوي فاتح",
  ocean: "محيطي",
  forest: "حرجي",
  blush: "وردي فاتح",
  nude: "لحمي",
  multicolor: "متعدد الألوان",
  multi: "متعدد الألوان",
};

const GENDER_AR: Record<string, string> = {
  men: "رجالي",
  women: "نسائي",
  unisex: "للجنسين",
  kids: "أطفال",
  boys: "أولاد",
  girls: "بنات",
};

/**
 * The lookup key: lowercase, digits removed (a variant suffix such as
 * "Starlight8" or a code such as "Mydq3ae" must not become a new colour) and
 * anything that is not a letter or space dropped.
 */
function normalize(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/\d+/g, "")
    .replace(/[^a-z\s-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function capitalise(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** Synonyms that name the same colour collapse to one facet value. */
const COLOUR_SYNONYMS: Record<string, string> = {
  gray: "grey",
  silver2: "silver",
};

/**
 * The canonical facet value for a colour token: suffix digits removed,
 * synonyms folded, and "" when the token is a raw variant code rather than a
 * colour. Two tokens that name the same colour share one option (and one
 * filter value), so the facet never shows the same colour twice.
 */
export function colourKey(value: string): string {
  const key = normalize(value);
  if (!(key in COLOUR_AR)) return "";
  return COLOUR_SYNONYMS[key] ?? key;
}

/** True when the token names a colour we can label in both languages. */
export function isColour(value: string): boolean {
  return colourKey(value) !== "";
}

export function colourLabel(value: string, locale: Locale): string {
  const key = colourKey(value);
  const label = key ? COLOUR_AR[key] ?? capitalise(key) : capitalise(normalize(value));
  return label;
}

export function genderLabel(value: string, locale: Locale): string {
  if (locale === "ar") return GENDER_AR[value.trim().toLowerCase()] ?? value;
  return capitalise(value);
}
