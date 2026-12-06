import { Suspense } from "react";
import type { Metadata } from "next";
import HomeStructuredData from "@/components/HomeStructuredData";
import { CategoryGrid } from "@/components/home/CategoryGrid";
import { HomeHero, HomeHeroVisual, HomeHeroVisualFallback } from "@/components/home/HomeHero";
import {
  FreshnessFallback,
  FreshnessLine,
  HomeLiveSections,
  HomeLiveSkeleton,
} from "@/components/home/HomeLive";
import { HowItWorks } from "@/components/home/HowItWorks";
import { getStrings } from "@/lib/i18n";
import { resolveRequestLocale } from "@/lib/i18n-server";
import { localeAlternates } from "@/lib/locale-url";
import { HOME_MARKET } from "@/lib/market";
import { carriedProbe } from "@/lib/probe-carry";
import { buildShareCard, shareCardMetadata } from "@/lib/social-card";
import { siteOrigin } from "@/lib/site-origin";
// The home body is pure design-system utilities, so this route ships only the
// app sheet. Every shared header/footer class lives in globals.css; the legacy
// surface sheet (71 KB render-blocking) belongs to the older screens and is
// not needed here. Dropping it is the first bite of the Phase-2 CSS deletion.
import "./globals.css";

/**
 * The new home page (REEA-1796, plan §5.3 screen 1, docs/specs/home.md).
 *
 * The page is split into a static shell and two streamed live blocks:
 *  - the shell (top bar, freshness slot, hero, category grid, how-it-works)
 *    paints from committed copy, so LCP is the hero H1 and not a retailer
 *    fan-out;
 *  - freshness, price drops, trending and the retailer panel stream in behind
 *    Suspense from the ONE data seam in `lib/home/data.ts`, with skeletons at
 *    their final dimensions.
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
  const card = buildShareCard({
    surface: "home",
    locale,
    origin,
    canonicalUrl: alternates.canonical,
    name: t.homeTitle,
    offers: [],
    coupons: [],
    scope: HOME_MARKET,
    nowMs: Date.now(),
    requireStamp: true,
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
      />
      <div className="mx-auto w-full max-w-[1200px] px-4 pb-12 md:px-8">
        <CategoryGrid locale={locale} />
        <Suspense fallback={<HomeLiveSkeleton locale={locale} />}>
          <HomeLiveSections locale={locale} />
        </Suspense>
        <HowItWorks locale={locale} />
      </div>
    </>
  );
}
