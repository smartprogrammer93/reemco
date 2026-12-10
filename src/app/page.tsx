import { Suspense } from "react";
import type { Metadata } from "next";
import HomeStructuredData from "@/components/HomeStructuredData";
import { DepartmentGrid, DepartmentGridSkeleton } from "@/components/home/DepartmentGrid";
import { DepartmentSections } from "@/components/home/DepartmentSections";
import { HomeHero, HomeHeroVisual, HomeHeroVisualFallback } from "@/components/home/HomeHero";
import {
  FreshnessFallback,
  FreshnessLine,
  HomeLiveSkeleton,
} from "@/components/home/HomeLive";
import { HowItWorks } from "@/components/home/HowItWorks";
import { getStrings } from "@/lib/i18n";
import { resolveRequestLocale } from "@/lib/i18n-server";
import { localeAlternates } from "@/lib/locale-url";
import { carriedProbe } from "@/lib/probe-carry";
import { buildBrandShareCard, shareCardMetadata } from "@/lib/social-card";
import { siteOrigin } from "@/lib/site-origin";
// The home body is pure design-system utilities, so this route ships only the
// app sheet. Every shared header/footer class lives in globals.css; the legacy
// surface sheet (71 KB render-blocking) belongs to the older screens and is
// not needed here. Dropping it is the first bite of the Phase-2 CSS deletion.
import "./globals.css";

/**
 * The new home page (departments plan D2, plan §5.3 screen 1,
 * docs/specs/home.md).
 *
 * The page is split into a static shell and streamed live blocks:
 *  - the shell (top bar, freshness slot, hero) paints from committed copy, so
 *    LCP is the hero H1 and not a retailer fan-out;
 *  - the department grid streams under the search box with a reserved
 *    skeleton, then deals, trending and stores grouped by department stream
 *    from the ONE catalog seam in `lib/departments/data.ts`.
 *
 * Metadata is static too. The old page awaited the same fan-out inside
 * `generateMetadata`, which pushed the first byte out by seconds; the share
 * card keeps its branded image but no longer asserts a price the shell has
 * not collected yet.
 */
export async function generateMetadata(): Promise<Metadata> {
  const locale = await resolveRequestLocale();
  const t = getStrings(locale);
  const origin = siteOrigin();
  const alternates = localeAlternates({ locale, origin, path: "/" });
  // A branded card: the mark, the tagline and the home title. No price is
  // asserted (the shell has collected nothing yet) and no "live" claim is
  // made — prices are checked at each store on a schedule.
  const card = buildBrandShareCard({
    surface: "home",
    locale,
    origin,
    canonicalUrl: alternates.canonical,
    name: t.homeTitle,
    description: t.homeDescription,
  });
  return {
    title: t.homeTitle,
    description: t.homeDescription,
    alternates: { canonical: alternates.canonical, languages: alternates.languages },
    ...shareCardMetadata(card),
  };
}

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const params = await searchParams;
  // REEA-1714 — a tagged landing page stays tagged through the hero search.
  const probe = carriedProbe(params.probe);
  const locale = await resolveRequestLocale();
  const origin = siteOrigin();
  return (
    <>
      <HomeStructuredData origin={origin} />
      <Suspense fallback={<FreshnessFallback />}>
        <FreshnessLine locale={locale} />
      </Suspense>
      <HomeHero
        locale={locale}
        probe={probe}
        visual={
          <Suspense fallback={<HomeHeroVisualFallback />}>
            <HomeHeroVisual locale={locale} />
          </Suspense>
        }
        tiles={
          <Suspense fallback={<DepartmentGridSkeleton />}>
            <DepartmentGrid locale={locale} />
          </Suspense>
        }
      />
      <div className="mx-auto w-full max-w-[1200px] px-4 pb-12 md:px-8">
        <Suspense fallback={<HomeLiveSkeleton locale={locale} />}>
          <DepartmentSections locale={locale} />
        </Suspense>
        <HowItWorks locale={locale} />
      </div>
    </>
  );
}
