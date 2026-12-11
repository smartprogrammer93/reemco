/**
 * The market-name fragments the cross-market row and headline copy builds.
 *
 * A closed set of eight literals — split out of the dictionaries so a CLIENT
 * component that prints "Saudi price" does not pull both full language tables
 * into the bundle. Values are the same literals the dictionaries ship.
 */
import type { Locale } from "./i18n";

export const MARKET_COPY = {
  en: {
    countryKW: "Kuwait",
    countrySA: "Saudi Arabia",
    countryEG: "Egypt",
    marketPrice: "{market} price",
    marketStock: "{market} stock",
    crossMarketHeadline: "No {market} offer · {marketOther} price from {price}",
    crossMarketHeadlinePending: "{marketOther} price from {price}",
    crossMarketLead: "{market} price {price}",
  },
  ar: {
    countryKW: "الكويت",
    countrySA: "السعودية",
    countryEG: "مصر",
    marketPrice: "سعر {market}",
    marketStock: "مخزون {market}",
    crossMarketHeadline: "لا يوجد عرض في {market} · سعر {marketOther} من {price}",
    crossMarketHeadlinePending: "سعر {marketOther} من {price}",
    crossMarketLead: "سعر {market} {price}",
  },
} as const satisfies Record<Locale, Record<string, string>>;
