import type { Metadata } from "next";
import { DealsPageView } from "@/components/deals/DealsPageView";
import { dealsCopy } from "@/lib/deals/copy";
import { parseDealsParams } from "@/lib/deals/view";
import { resolveRequestLocale } from "@/lib/i18n-server";
import { localeAlternates } from "@/lib/locale-url";
import { siteOrigin } from "@/lib/site-origin";
import "../globals.css";

/**
 * `/price-drops` — the same Deals page under its long-standing address. Both
 * routes render the one catalog read and the one view model, so they cannot
 * disagree about which drops are validated (docs/specs/deals.md D-10).
 */
export const dynamic = "force-dynamic";

type DealsSearchParams = Promise<{ [key: string]: string | string[] | undefined }>;

export async function generateMetadata(): Promise<Metadata> {
  const locale = await resolveRequestLocale();
  const copy = dealsCopy(locale);
  const alternates = localeAlternates({ locale, origin: siteOrigin(), path: "/price-drops" });
  return {
    title: `${copy.h1} — Reemco`,
    description: copy.line,
    alternates: { canonical: alternates.canonical, languages: alternates.languages },
  };
}

export default async function PriceDrops({
  searchParams,
}: {
  searchParams: DealsSearchParams;
}) {
  const locale = await resolveRequestLocale();
  const params = parseDealsParams(await searchParams);
  return <DealsPageView route="/price-drops" locale={locale} params={params} />;
}
