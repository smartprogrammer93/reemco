/**
 * The counted-noun sentences the results shelf prints about a query.
 *
 * A closed set of literals (the Arabic dual/few/many ladder), split out of the
 * dictionaries so a CLIENT card does not pull both full language tables into
 * the bundle. Values are the same literals the dictionaries ship.
 */
import type { Locale } from "./i18n";

export const SHELF_COPY = {
  en: {
    exactModelCountOne: "1 store carries this exact model",
    exactModelCountDual: "{n} stores carry this exact model",
    exactModelCountFew: "{n} stores carry this exact model",
    exactModelCountMany: "{n} stores carry this exact model",
    exactModelNoneInMarketOne: "1 store carries this model · none in {market}",
    exactModelNoneInMarketDual: "{n} stores carry this model · none in {market}",
    exactModelNoneInMarketFew: "{n} stores carry this model · none in {market}",
    exactModelNoneInMarketMany: "{n} stores carry this model · none in {market}",
    inScopeCountOne: "1 in-scope product for “{q}”",
    inScopeCountDual: "{n} in-scope products for “{q}”",
    inScopeCountFew: "{n} in-scope products for “{q}”",
    inScopeCountMany: "{n} in-scope products for “{q}”",
  },
  ar: {
    exactModelCountOne: "متجر واحد يبيع هذا الموديل بالضبط",
    exactModelCountDual: "متجران يبيعان هذا الموديل بالضبط",
    exactModelCountFew: "{n} متاجر تبيع هذا الموديل بالضبط",
    exactModelCountMany: "{n} متجرًا يبيع هذا الموديل بالضبط",
    exactModelNoneInMarketOne: "متجر واحد يبيع هذا الموديل · لا يوجد عرض في {market}",
    exactModelNoneInMarketDual: "متجران يبيعان هذا الموديل · لا يوجد عرض في {market}",
    exactModelNoneInMarketFew: "{n} متاجر تبيع هذا الموديل · لا يوجد عرض في {market}",
    exactModelNoneInMarketMany: "{n} متجرًا يبيع هذا الموديل · لا يوجد عرض في {market}",
    inScopeCountOne: "منتج واحد ضمن نطاق البحث عن «{q}»",
    inScopeCountDual: "منتجان ضمن نطاق البحث عن «{q}»",
    inScopeCountFew: "{n} منتجات ضمن نطاق البحث عن «{q}»",
    inScopeCountMany: "{n} منتجًا ضمن نطاق البحث عن «{q}»",
  },
} as const satisfies Record<Locale, Record<string, string>>;
