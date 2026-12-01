import { Suspense, cache } from "react";
import type { Metadata } from "next";
import LocaleLink from "@/components/LocaleLink";
import { notFound } from "next/navigation";
import { after } from "next/server";
import { cookies, headers } from "next/headers";
import CategoryAgeLine from "@/components/CategoryAgeLine";
import CategoryShelf from "@/components/CategoryShelf";
import CategoryMarketLead from "@/components/CategoryMarketLead";
import CategoryShelfSkeleton from "@/components/CategoryShelfSkeleton";
import CategoryStructuredData from "@/components/CategoryStructuredData";
import {
  CATEGORY_SLUGS,
  CATEGORY_SURFACES,
  categoryBySlug,
  categoryHref,
  categoryPageCopy,
  categoryShelfDef,
} from "@/lib/categories";
import { mergeCategoryStage, type CategoryStage } from "@/lib/category-shelf";
import {
  collectLiveResultsStagedAdmitted,
  type LiveSearchStages,
} from "@/lib/collect/live-search";
import { readLaneRetirement } from "@/lib/collect/lane-health";
import { readUnreachableLanes } from "@/lib/collect/zone-status";
import { MARKET_COOKIE, resolveResultsMarket, type CountryCode } from "@/lib/country";
import { resolveRequestLocale } from "@/lib/i18n-server";
import { countryLabel } from "@/lib/results-meta";
import { fill, getStrings, type Locale } from "@/lib/i18n";
import { buildShareCard, shareCardMetadata } from "@/lib/social-card";
import { localeAlternates } from "@/lib/locale-url";
import { siteOrigin } from "@/lib/site-origin";
import "../../surfaces.css";
// REEA-1395 — external app sheet, imported after surfaces.css for cascade order.
import "../../globals.css";

/**
 * REEA-1268 (Bet 1a, rank 2) — the shopper-facing category browse surface.
 *
 * `/c/<slug>` is a NEW route, not a re-dressed `/results?q=`. Its shelf is a
 * live per-query retailer fan-out at request time over the static seed terms
 * in `lib/categories.ts` — no bundled catalogue and no stored snapshot is
 * presented as live. The same staged collection the results page runs feeds
 * the streamed shelf, so the first live card can paint while slower lanes are
 * still answering; the settled count/coverage line is folded over the cards
 * the page actually painted (REEA-1268 D-3).
 *
 * An unknown slug 404s. There is no fallback page: the eight approved surfaces
 * are the whole browse taxonomy, and a typo must not invent a category.
 */
type CategoryParams = Promise<{ slug: string }>;

/**
 * REEA-1335 — one request-scoped category fan-out. The head metadata's share
 * card has to describe the SAME shelf the page paints (no "Collecting live
 * prices" on a page that already shows prices), so generateMetadata and the
 * page body share this cached loader instead of running the fan-out twice.
 */
const loadCategoryData = cache(
  async (slug: string, locale: Locale, country: CountryCode | null) => {
    const def = categoryBySlug(slug);
    if (!def) return null;
    const renderStartMs = Date.now();
    // REEA-1078 S2/AC9 — the category fan-out obeys the same retired-lane and
    // unreachable-lane reads as every other serve path.
    const [retirement, unreachableLanes] = await Promise.all([
      readLaneRetirement(),
      readUnreachableLanes(),
    ]);
    // The live fan-out starts here, one admitted staged run per seed term, in
    // parallel. Each run is the SAME collection path the results page uses.
    const runs = await Promise.all(
      def.queries.map(async (term) => {
        try {
          const stages = await collectLiveResultsStagedAdmitted(term, {
            locale,
            retiredLanes: retirement.retired,
            readmittedLanes: retirement.readmitted,
          });
          return { term, stages };
        } catch {
          return { term, stages: null as LiveSearchStages | null };
        }
      }),
    );
    // One merged category flush per adapter-arrival stage. The final flush
    // reads every term's BOUNDED converged snapshot, so the settled shelf
    // speaks for the whole run (REEA-1296 AC5).
    const maxStages = runs.reduce(
      (max, run) => Math.max(max, run.stages?.stages.length ?? 0),
      0,
    );
    const stages: Promise<CategoryStage>[] = [];
    for (let index = 0; index < maxStages; index += 1) {
      const final = index === maxStages - 1;
      stages.push(
        Promise.all(
          runs.map(async (run) => {
            const handle = run.stages;
            const promise = handle
              ? final
                ? handle.allSettled.then((snap) => snap ?? handle.final)
                : handle.stages[index]
              : undefined;
            if (!promise) return { term: run.term, snap: null };
            try {
              return { term: run.term, snap: await promise };
            } catch {
              return { term: run.term, snap: null };
            }
          }),
        ).then((parts) =>
          mergeCategoryStage(
            parts,
            def,
            country,
            false,
            def.queries.length,
          ),
        ),
      );
    }
    return { def, renderStartMs, retirement, unreachableLanes, runs, stages };
  },
);

/**
 * REEA-1268 D-2 / REEA-1189 pattern — a category surface is an indexed URL:
 * it carries a category-specific title/description in the session locale and
 * a self-referencing canonical at the one `/c/<slug>` address.
 *
 * REEA-1335 — AC-2/AC-3: the same head now carries the share-preview card,
 * derived from the final painted shelf stage (the same cards the page shows),
 * so the preview's retailer count/price/age cannot disagree with the shelf.
 */
export async function generateMetadata({
  params,
}: {
  params: CategoryParams;
}): Promise<Metadata> {
  const { slug } = await params;
  const def = categoryBySlug(slug);
  if (!def) return { title: "Not found — Reemco" };
  const locale = await resolveRequestLocale();
  const t = getStrings(locale);
  // Same market chain as the page body: the shopper's saved market decides
  // the localized title, never a hard-coded Kuwait claim on a Saudi view.
  const prefs = await readCategoryPrefs();
  const country = resolveResultsMarket(
    undefined,
    undefined,
    prefs.marketCookie,
    prefs.acceptLanguage,
  );
  const market = countryLabel(country, locale);
  // REEA-1321 — the category surface is an indexable route, so it carries the
  // self-canonical for its locale plus the reciprocal en/ar/x-default
  // alternates (home, results, PDP and category are the four AC4 surfaces).
  const alternates = localeAlternates({
    locale,
    origin: siteOrigin(),
    path: `/c/${def.slug}`,
  });
  // REEA-1335 — AC-2/AC-3: the share card describes the final painted shelf
  // stage (the same cards the page shows), so the preview's retailer count,
  // price and age cannot disagree with the shelf.
  const data = await loadCategoryData(slug, locale, country);
  let finalStage: CategoryStage | null = null;
  if (data && data.stages.length > 0) {
    try {
      finalStage = await data.stages[data.stages.length - 1];
    } catch {
      finalStage = null;
    }
  }
  const cards = finalStage?.cards ?? [];
  const offers = cards.flatMap((card) => card.offers ?? []);
  const coupons = cards.flatMap((card) => card.coupons ?? []);
  const card = buildShareCard({
    surface: "category",
    locale,
    origin: siteOrigin(),
    canonicalUrl: alternates.canonical,
    name: def.label[locale],
    offers,
    coupons,
    scope: country,
    nowMs: data?.renderStartMs ?? Date.now(),
    // The shelf paints only live observations (REEA-1268/1296); a row without
    // its own stamp is not a price claim.
    requireStamp: true,
  });
  return {
    title: fill(t.productMetaTitle, { title: def.label[locale], country: market }),
    description: fill(t.productMetaDescription, {
      title: def.label[locale],
      country: market,
    }),
    alternates: { canonical: alternates.canonical, languages: alternates.languages },
    ...shareCardMetadata(card),
  };
}

export const dynamic = "force-dynamic";
// Same live-collection headroom tier as the results/product segments
// (REEA-391): the category fan-out keeps its late hops alive behind the
// response, so the ceiling must cover the staged walk.
export const maxDuration = 45;

// REEA-1268 — the browse taxonomy is closed: the eight approved slugs are the
// whole surface, so an unknown slug must 404 instead of rendering a soft-404
// category page. The page body still runs per request (`force-dynamic`); these
// params only tell the router which segments exist.
export const dynamicParams = false;
export function generateStaticParams() {
  return CATEGORY_SLUGS.map((slug) => ({ slug }));
}

/** Request-time market preference; same chain as the results page. */
async function readCategoryPrefs(): Promise<{
  marketCookie: string | undefined;
  acceptLanguage: string | null;
}> {
  try {
    const cookieStore = await cookies();
    const headersList = await headers();
    return {
      marketCookie: cookieStore.get(MARKET_COOKIE)?.value,
      acceptLanguage: headersList.get("accept-language"),
    };
  } catch {
    return { marketCookie: undefined, acceptLanguage: null };
  }
}

export default async function CategoryPage({
  params,
}: {
  params: CategoryParams;
}) {
  const { slug } = await params;
  const def = categoryBySlug(slug);
  if (!def) notFound();
  const locale = await resolveRequestLocale();
  const copy = categoryPageCopy(locale);
  const prefs = await readCategoryPrefs();
  const country = resolveResultsMarket(
    undefined,
    undefined,
    prefs.marketCookie,
    prefs.acceptLanguage,
  );
  // Category pages do not expose the stock toggle; the default view hides
  // out-of-stock rows exactly like the results page's default.
  const data = await loadCategoryData(slug, locale, country);
  if (!data) notFound();
  const { renderStartMs, runs, stages, unreachableLanes } = data;

  // Keep the hops still in flight alive behind the finished response so the
  // run's converged answer lands in the memo for the next request.
  after(async () => {
    await Promise.all(
      runs.map(async (run) => {
        if (!run.stages) return;
        try {
          await run.stages.allSettled;
        } catch {
          // A rejected tail must never surface as a failed render.
        }
      }),
    );
  });

  const [termsBefore, termsAfter] = copy.searchedLive.split("{terms}");
  return (
    <div
      className="category-viewport-reserve mx-auto w-full py-6"
      style={{
        maxWidth: "var(--rc-layout-max-w)",
        paddingInline: "var(--rc-gutter)",
      }}
    >
      <nav aria-label={copy.breadcrumbBrowse} className="rc-cat-crumb">
        <LocaleLink href="/">{copy.breadcrumbHome}</LocaleLink>
        <span aria-hidden>/</span>
        <span>{copy.breadcrumbBrowse}</span>
        <span aria-hidden>/</span>
        <bdi>{def.label[locale]}</bdi>
      </nav>
      <header className="rc-cat-hero">
        <p className="rc-cat-kicker">
          <span className="rc-pulse" aria-hidden />
          {copy.liveShelf}
        </p>
        <h1>{def.label[locale]}</h1>
        <p className="rc-cat-blurb">{def.blurb[locale]}</p>
        <p className="rc-cat-live-note">{copy.liveShelfNote}</p>
        <p className="rc-cat-terms">
          {termsBefore}
          <bdi className="lat">{def.queries.join(" · ")}</bdi>
          {termsAfter}
        </p>
      </header>
      {stages.length > 0 ? (
        <>
          {/* REEA-1296 AC2 — the market-lead statement streams in ABOVE the
              shelf, in its own boundary so it never delays the first card.
              It folds the same paint chain the shelf runs (server component
              CategoryMarketLead), so the statement and the cards agree. */}
          <Suspense fallback={null}>
            <CategoryMarketLead stages={stages} country={country} locale={locale} />
          </Suspense>
          {/* REEA-1306 — the crawler-facing half of the same paint chain:
              an ItemList built from the cards this shelf actually paints, in
              paint order, pointing at the same `/product/<id>` paths. Its own
              boundary, so the H1/canonical shell is unaffected and the script
              lands when the run settles. */}
          <Suspense fallback={null}>
            <CategoryStructuredData
              stages={stages}
              country={country}
              name={def.label[locale]}
            />
          </Suspense>
          {/* REEA-1516 AC-1 — the page-level collection age ABOVE the first
              card, in the results page's own grammar (`collected live 22s
              ago` / `جُمعت مباشرة قبل 22 ثانية`). It suspends on the SAME
              final flush the shelf paints, so the stated age cannot disagree
              with the shelf it labels, and it paints in its own boundary so
              the first card still streams independently. */}
          <Suspense fallback={null}>
            <CategoryAgeLine
              stages={stages}
              locale={locale}
              renderStartMs={renderStartMs}
            />
          </Suspense>
          <Suspense fallback={<CategoryShelfSkeleton locale={locale} />}>
            <CategoryShelf
              stages={stages}
              def={categoryShelfDef(def)}
              country={country}
              locale={locale}
              renderStartMs={renderStartMs}
              shareOrigin={siteOrigin()}
              unreachableLanes={unreachableLanes}
            />
          </Suspense>
        </>
      ) : (
        <p className="rc-cat-count-line" role="status">
          {fill(copy.emptyShelf, { checked: 0 })}
        </p>
      )}
      <nav aria-label={copy.browseOther} className="rc-cat-other">
        <h2>{copy.browseOther}</h2>
        <ul>
          {CATEGORY_SURFACES.filter((c) => c.slug !== def.slug).map((c) => (
            <li key={c.slug}>
              <LocaleLink href={categoryHref(c.slug)}>{c.label[locale]}</LocaleLink>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
