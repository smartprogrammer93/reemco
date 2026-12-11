/**
 * The age / store-count phrases the shopper surfaces print next to a price.
 *
 * These used to live in lib/i18n.ts beside the full dictionaries, which meant
 * every client component that prints "Checked 4m ago" pulled both language
 * tables into the client bundle. The phrases are a closed, tiny set, so they
 * carry their own table here and the dictionaries stay server-side. The values
 * are the same literals the dictionaries ship (a test pins them).
 *
 * Pure in (locale, seconds): no clock, no Intl, so SSR and hydration agree.
 */
import type { Locale } from "./i18n";

const AGE = {
  en: {
    ageSec: "{n}s ago",
    ageMin: "{n}m ago",
    ageHour: "{n}h ago",
    ageDay: "{n}d ago",
    checkedLead: "Checked",
    checkedJustNow: "Checked just now",
    justNow: "just now",
    dateUnknown: "date unknown",
    storesLine: "Prices from {stores} · updated {age}",
  },
  ar: {
    ageSec: "قبل {n}ث",
    ageMin: "قبل {n}د",
    ageHour: "قبل {n}س",
    ageDay: "قبل {n}ي",
    checkedLead: "حُدِّث",
    checkedJustNow: "حُدِّث الآن",
    justNow: "الآن",
    dateUnknown: "وقت غير معروف",
    storesLine: "الأسعار من {stores} · حُدِّثت {age}",
  },
} as const;

function fill(tpl: string, values: Record<string, string | number>): string {
  return tpl.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? ""));
}

/** REEA-1773 — the store phrase for the one quiet provenance line. */
export function storesNoun(locale: Locale, n: number): string {
  const count = Math.max(0, Math.floor(n));
  if (locale === "en") {
    return count === 1 ? "1 Kuwait store" : `${count} Kuwait stores`;
  }
  if (count === 1) return "متجر واحد في الكويت";
  if (count === 2) return "متجرين في الكويت";
  if (count >= 3 && count <= 10) return `${count} متاجر في الكويت`;
  return `${count} متجرًا في الكويت`;
}

/** REEA-1773 — the one quiet line: "Prices from N Kuwait stores · updated …". */
export function storesLineText(locale: Locale, n: number, age: string | null): string {
  const t = AGE[locale];
  if (n <= 0) return "";
  return fill(t.storesLine, { stores: storesNoun(locale, n), age: age ?? t.dateUnknown });
}

/**
 * REEA-1069 + REEA-1096 D8 — the Arabic duration phrase the signed RTL
 * checklist requires (`قبل دقيقتين` / `قبل 4 دقائق` / `قبل 26 دقيقة`).
 */
function arabicAgePhrase(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const unit =
    s < 60 ? ["لحظة", "ثانية", "ثانيتين", "ثوانٍ", "ثانية"]
    : s < 3600 ? ["دقيقة", "دقيقة", "دقيقتين", "دقائق", "دقيقة"]
    : s < 86400 ? ["ساعة", "ساعة", "ساعتين", "ساعات", "ساعة"]
    : ["يوم", "يوم", "يومين", "أيام", "يوم"];
  const n = s < 60 ? s : s < 3600 ? Math.floor(s / 60) : s < 86400 ? Math.floor(s / 3600) : Math.floor(s / 86400);
  if (n === 1) return `قبل ${unit[1]}`;
  if (n === 2) return `قبل ${unit[2]}`;
  if (n >= 3 && n <= 10) return `قبل ${n} ${unit[3]}`;
  return `قبل ${n} ${unit[4]}`;
}

/** REEA-930 scope 1 — the localized short age (s/m/h/d ladder). */
export function localizedAge(locale: Locale, seconds: number): string {
  const t = AGE[locale];
  const s = Math.max(0, Math.floor(seconds));
  const n =
    s < 60 ? s : s < 3600 ? Math.floor(s / 60) : s < 86400 ? Math.floor(s / 3600) : Math.floor(s / 86400);
  return fill(s < 60 ? t.ageSec : s < 3600 ? t.ageMin : s < 86400 ? t.ageHour : t.ageDay, { n });
}

/** REEA-1069 — humanised, locale-correct "checked" age for offer rows. */
export function checkedAgeLabel(locale: Locale, seconds: number): string {
  const t = AGE[locale];
  const s = Math.max(0, Math.floor(seconds));
  if (locale === "en") {
    if (s < 60) return t.checkedJustNow;
    return `${t.checkedLead} ${localizedAge("en", s).replace(/ ago$/, "")} ago`;
  }
  if (s <= 5) return t.checkedJustNow;
  return `${t.checkedLead} ${arabicAgePhrase(s)}`;
}

/** REEA-1747 B — the bare age for a column that already names the field. */
export function checkedAgeBareLabel(locale: Locale, seconds: number): string {
  const t = AGE[locale];
  const s = Math.max(0, Math.floor(seconds));
  if (locale === "en") {
    if (s < 60) return t.justNow;
    return localizedAge("en", s);
  }
  if (s <= 5) return t.justNow;
  return arabicAgePhrase(s);
}

/** REEA-1096 D8 — the bare duration for the results meta line. */
export function collectedAgeLabel(locale: Locale, seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (locale === "en") return localizedAge("en", s);
  return arabicAgePhrase(s);
}
