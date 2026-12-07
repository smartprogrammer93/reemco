import type { Metadata } from "next";
import WishlistBody from "@/components/shopper/WishlistBody";
import { resolveRequestLocale } from "@/lib/i18n-server";
import { shopperCopy } from "@/lib/shopper-copy";
import { localeAlternates } from "@/lib/locale-url";
import { siteOrigin } from "@/lib/site-origin";
import "../globals.css";

/**
 * `/wishlist` — the shopper's saved products (plan §5.3 item 6).
 *
 * The list is on this device, so the page is not a catalog read: no fan-out, no
 * catalog database, no request-path cost. It is `noindex` because the HTML a
 * crawler receives carries the skeleton, not the shopper's own list.
 */
export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await resolveRequestLocale();
  const t = shopperCopy(locale);
  const alternates = localeAlternates({ locale, origin: siteOrigin(), path: "/wishlist" });
  return {
    title: `${t.wishlistTitle} — Reemco`,
    description: t.wishlistEmptyBody,
    alternates: { canonical: alternates.canonical, languages: alternates.languages },
    robots: { index: false, follow: true },
  };
}

export default async function WishlistPage() {
  const locale = await resolveRequestLocale();
  return <WishlistBody locale={locale} />;
}
