/**
 * REEA-1818 — the quick-search example pills are real queries a shopper can
 * tap, so they follow the page's language: Arabic examples on /ar, English on
 * /. They are content, not chrome, so they stay out of the i18n table (the
 * search runs exactly the string shown). Shared by the home hero and the 404
 * so neither surface can fall back to an English-only row on the Arabic page.
 */
import type { Locale } from "@/lib/i18n";

export const EXAMPLE_QUERIES: Record<Locale, readonly string[]> = {
  en: ["iPhone 17 Pro", "WH-1000XM6", "Scope II keyboard"],
  ar: ["آيفون 17 برو", "غسالة", "لابتوب"],
};
