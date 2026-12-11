/**
 * Price and discount formatting for the shopper design system (REEA-1790).
 *
 * Deliberately free of Intl / toLocaleString: every helper is a pure string
 * transform, so it produces the same bytes on the server and in the browser.
 * That is the hydration-safety rule (React #418) applied to money: KWD only,
 * always 3 decimals, never a locale-dependent group separator.
 *
 * EN: `KD 13.900` · AR: `13.900 د.ك` — Western Arabic digits in both, wrapped
 * in <bdi> by PriceTag so bidi cannot reorder the digits and the currency.
 */

export type Locale = "en" | "ar";

/** KWD amount with exactly three decimals and thousands grouping. */
export function formatKwd(amount: number, locale: Locale): string {
  const safe = Number.isFinite(amount) && amount >= 0 ? amount : 0;
  const fixed = safe.toFixed(3);
  const [whole, decimals] = fixed.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return locale === "ar" ? `${grouped}.${decimals} د.ك` : `KD ${grouped}.${decimals}`;
}

/** Thousands-grouped integer, deterministic (no Intl on the client). */
export function formatInt(value: number): string {
  const safe = Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0;
  return String(safe).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Whole-percent drop from a validated was-price. U+2212, never a hyphen. */
export function discountPercent(now: number, was: number): number | null {
  if (!(was > 0) || !(now >= 0) || now >= was) return null;
  return Math.max(1, Math.round((1 - now / was) * 100));
}

/**
 * "KD 0.505 / kg" · "0.505 د.ك / كجم" — the unit price of a consumable
 * listing, with its basis stated so a KD/kg is never read as a KD/L.
 */
export function unitPriceLabel(
  unitPrice: { basis: "kg" | "L" | "100ml" | "100pcs"; value: number },
  locale: Locale,
): string {
  const basis =
    locale === "ar"
      ? unitPrice.basis === "kg"
        ? "كجم"
        : unitPrice.basis === "L"
          ? "لتر"
          : unitPrice.basis === "100ml"
            ? "100 مل"
            : "100 قطعة"
      : unitPrice.basis === "kg"
        ? "kg"
        : unitPrice.basis === "L"
          ? "L"
          : unitPrice.basis === "100ml"
            ? "100 ml"
            : "100 pcs";
  return `${formatKwd(unitPrice.value, locale)} / ${basis}`;
}

/** `−18 %` with U+2212 and a thin space before the percent sign. */
export function discountLabel(now: number, was: number): string | null {
  const pct = discountPercent(now, was);
  return pct === null ? null : `−${pct}\u2009%`;
}

/** "at 7 stores" / "في 7 متاجر" — counts are catalog facts, passed in.
 *  Singular/dual forms matter: "at 1 stores" was the visible defect on a
 *  one-retailer card. */
export function storeCountLabel(count: number, locale: Locale): string {
  const n = Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
  if (locale === "en") return n === 1 ? "at 1 store" : `at ${n} stores`;
  if (n === 1) return "في متجر واحد";
  if (n === 2) return "في متجرين";
  if (n >= 3 && n <= 10) return `في ${n} متاجر`;
  return `في ${n} متجرًا`;
}

/** "6 colours" / "6 ألوان". */
export function variantCountLabel(count: number, locale: Locale): string {
  return locale === "ar" ? `${count} ألوان` : `${count} colours`;
}

/** Two-letter monogram for a retailer without a committed mark. Never blank. */
export function monogram(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "•";
  if (words.length === 1) return Array.from(words[0]).slice(0, 2).join("");
  return words
    .slice(0, 2)
    .map((w) => Array.from(w)[0] ?? "")
    .join("");
}
