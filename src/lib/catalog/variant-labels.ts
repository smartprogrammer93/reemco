/**
 * Catalog variant tokens → shopper labels (plan D3.3 item 7).
 *
 * Colour and audience values arrive as the catalog's own tokens ("black",
 * "men"). An Arabic shopper reads them in Arabic; an English shopper sees the
 * token capitalised. Unknown values fall back to the token, never to a dash.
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
  purple: "بنفسجي",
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
  rose: "وردي",
  champagne: "شامبانيا",
  bronze: "برونزي",
  cream: "كريمي",
  clear: "شفاف",
};

const GENDER_AR: Record<string, string> = {
  men: "رجالي",
  women: "نسائي",
  unisex: "للجنسين",
  kids: "أطفال",
  boys: "أولاد",
  girls: "بنات",
};

function capitalise(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export function colourLabel(value: string, locale: Locale): string {
  if (locale === "ar") {
    return COLOUR_AR[value.trim().toLowerCase()] ?? capitalise(value);
  }
  return capitalise(value);
}

export function genderLabel(value: string, locale: Locale): string {
  if (locale === "ar") return GENDER_AR[value.trim().toLowerCase()] ?? value;
  return capitalise(value);
}
