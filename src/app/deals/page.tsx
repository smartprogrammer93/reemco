import { permanentRedirect } from "next/navigation";
import { resolveRequestLocale } from "@/lib/i18n-server";
import { localizedPath } from "@/lib/locale-url";

/**
 * REEA-1647 — `/deals` was advertised in the discovery defect but had no
 * route (404). It is an alias for the live `/price-drops` listing, not a
 * second implementation: the redirect keeps one canonical surface and keeps
 * the Arabic shopper on the `/ar/price-drops` twin.
 */
export default async function Deals() {
  const locale = await resolveRequestLocale();
  permanentRedirect(localizedPath(locale, "/price-drops"));
}
