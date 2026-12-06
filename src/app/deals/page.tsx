import type { Metadata } from "next";
import { DealsPageView } from "@/components/deals/DealsPageView";
import { dealsCopy } from "@/lib/deals/copy";
import { parseDealsParams } from "@/lib/deals/view";
import { resolveRequestLocale } from "@/lib/i18n-server";
import { localeAlternates } from "@/lib/locale-url";
import { siteOrigin } from "@/lib/site-origin";
import "../globals.css";

/**
 * `/deals` — the Deals / Price-drops page (plan §5.3 item 4,
 * docs/specs/deals.md). It is a real page, not a redirect: it renders the same
 * validated catalog set as `/price-drops`, so both routes answer with the same
 * rows and order.
 */
export const dynamic = "force-dynamic";

type DealsSearchParams = Promise<{ [key: string]: string | string[] | undefined }>;

export async function generateMetadata(): Promise<Metadata> {
  const locale = await resolveRequestLocale();
  const copy = dealsCopy(locale);
  const alternates = localeAlternates({ locale, origin: siteOrigin(), path: "/deals" });
  return {
    title: `${copy.h1} — Reemco`,
    description: copy.line,
    alternates: { canonical: alternates.canonical, languages: alternates.languages },
  };
}

export default async function Deals({
  searchParams,
}: {
  searchParams: DealsSearchParams;
}) {
  const locale = await resolveRequestLocale();
  const params = parseDealsParams(await searchParams);
  return <DealsPageView route="/deals" locale={locale} params={params} />;
}
