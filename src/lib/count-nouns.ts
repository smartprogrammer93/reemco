/**
 * REEA-1883 — counted nouns for the shopper-facing count rows.
 *
 * The department header, the home tile badges and the results count line all
 * state a catalog count, so they all have to inflect the noun. Arabic needs
 * the counted-noun form or the row reads machine-translated:
 *
 *   1        1 متجر / 1 منتج      (singular noun, not the accusative متجرًا)
 *   2        2 متجران / 2 منتجان
 *   3–10     N متاجر / N منتجات
 *   11–99    N متجرًا / N منتجًا
 *   100+     N متجر / N منتج
 *
 * The digit stays visible on every count row (the numbers are catalog facts);
 * only the noun changes.
 *
 * English is "1 store"/"N stores" and "1 product"/"N products". Pure string
 * work: no Intl, no clock, so SSR and hydration produce the same bytes.
 */
import { formatInt } from "@/components/ds/format";
import type { Locale } from "@/lib/i18n";

function count(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
}

/** "1 product" / "N products" / "منتج واحد" / "N منتجات".
 *
 *  `more` states a lower bound ("200+ products" / "أكثر من 200 منتج") when a
 *  read stopped at its cap: the page shows N of more, so N is not the total. */
export function productCountPhrase(value: number, locale: Locale, more = false): string {
  const n = count(value);
  if (locale === "en") {
    if (more) return `${formatInt(n)}+ products`;
    return n === 1 ? "1 product" : `${formatInt(n)} products`;
  }
  if (more) return n <= 10 ? `أكثر من ${formatInt(n)} منتجات` : `أكثر من ${formatInt(n)} منتج`;
  if (n === 1) return "1 منتج";
  if (n === 2) return "2 منتجان";
  if (n <= 10) return `${formatInt(n)} منتجات`;
  if (n <= 99) return `${formatInt(n)} منتجًا`;
  return `${formatInt(n)} منتج`;
}

/** "1 store" / "N stores" / "متجر واحد" / "N متاجر". */
export function storeCountPhrase(value: number, locale: Locale): string {
  const n = count(value);
  if (locale === "en") return n === 1 ? "1 store" : `${formatInt(n)} stores`;
  if (n === 1) return "1 متجر";
  if (n === 2) return "2 متجران";
  if (n <= 10) return `${formatInt(n)} متاجر`;
  if (n <= 99) return `${formatInt(n)} متجرًا`;
  return `${formatInt(n)} متجر`;
}

/** The results line's store clause: "1 Kuwait store" / "متجر واحد في الكويت". */
export function kuwaitStoreCountPhrase(value: number, locale: Locale): string {
  const n = count(value);
  if (locale === "en") return n === 1 ? "1 Kuwait store" : `${formatInt(n)} Kuwait stores`;
  return `${storeCountPhrase(n, locale)} في الكويت`;
}
