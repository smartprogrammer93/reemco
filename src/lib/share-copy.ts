/**
 * The share-message fragments the WhatsApp text and the copied summary build.
 *
 * A closed set of literals, split out of the dictionaries so a CLIENT share
 * control does not pull both full language tables into the bundle. Values are
 * the same literals the dictionaries ship.
 */
import type { Locale } from "./i18n";

export const SHARE_COPY = {
  en: {
    shareWaLead: "Kuwait price check",
    shareWaLink: "Price comparison:",
    shareWaNotStocked: "not stocked in Kuwait right now. Compare alternatives:",
    shareBestNowLead: "best now",
    shareVerifiedWord: "verified",
    staleSuffix: " · may be outdated",
  },
  ar: {
    shareWaLead: "مقارنة أسعار في الكويت",
    shareWaLink: "مقارنة الأسعار:",
    shareWaNotStocked: "غير متوفر في الكويت حالياً. قارن البدائل:",
    shareBestNowLead: "أفضل سعر الآن",
    shareVerifiedWord: "تم التحقق",
    staleSuffix: " · قد يكون غير محدَّث",
  },
} as const satisfies Record<Locale, Record<string, string>>;
