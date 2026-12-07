import type { Metadata } from "next";
import CompareBody from "@/components/shopper/CompareBody";
import { resolveRequestLocale } from "@/lib/i18n-server";
import { shopperCopy } from "@/lib/shopper-copy";
import { localeAlternates } from "@/lib/locale-url";
import { siteOrigin } from "@/lib/site-origin";
import "../globals.css";

/**
 * `/compare` — the side-by-side table (plan §5.3 item 6: up to 4 products).
 *
 * Same device-local list as the wishlist: no catalog read, no fan-out. `noindex`
 * for the same reason — the crawler sees the empty table, the shopper sees their
 * own selection.
 */
export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await resolveRequestLocale();
  const t = shopperCopy(locale);
  const alternates = localeAlternates({ locale, origin: siteOrigin(), path: "/compare" });
  return {
    title: `${t.compareTitle} — Reemco`,
    description: t.compareLead,
    alternates: { canonical: alternates.canonical, languages: alternates.languages },
    robots: { index: false, follow: true },
  };
}

export default async function ComparePage() {
  const locale = await resolveRequestLocale();
  return <CompareBody locale={locale} />;
}
