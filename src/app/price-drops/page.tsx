import type { Metadata } from "next";
import { after } from "next/server";
import LocaleLink from "@/components/LocaleLink";
import PriceDropListingView from "@/components/PriceDropListing";
import { collectLiveResultsStagedAdmitted, type LiveSearchStages } from "@/lib/collect/live-search";
import { readLaneRetirement } from "@/lib/collect/lane-health";
import { readUnreachableLanes } from "@/lib/collect/zone-status";
import { CATEGORY_SURFACES, categoryHref } from "@/lib/categories";
import { fill } from "@/lib/i18n";
import { resolveRequestLocale } from "@/lib/i18n-server";
import { localeAlternates } from "@/lib/locale-url";
import { siteOrigin } from "@/lib/site-origin";
import {
  buildPriceDropListing,
  priceDropCopy,
  PRICE_DROP_QUERIES,
  type PriceDropSnapshot,
} from "@/lib/price-drops";
import "../surfaces.css";
import "../globals.css";

/**
 * REEA-1647 — the missing "All price drops" destination.
 *
 * `/price-drops` is a LIVE listing, not a re-dressed search page and not a
 * bundled catalogue. The route fans out over the seed terms in
 * lib/price-drops.ts through the same staged collector the results and
 * category surfaces use, awaits the finalized snapshots, and paints every
 * offer whose own retailer listing carried a compare-at price above its
 * current price. The listing is server-rendered, so the first HTML response
 * already contains the markdown rows; there is no client-side empty shell.
 *
 * If the live checks genuinely found nothing, the page says so in words and
 * offers category/all-product paths out. A no-response load names that state
 * instead of showing a cached snapshot.
 */

export async function generateMetadata(): Promise<Metadata> {
  const locale = await resolveRequestLocale();
  const copy = priceDropCopy(locale);
  const origin = siteOrigin();
  const alternates = localeAlternates({ locale, origin, path: "/price-drops" });
  return {
    title: `${copy.title} — Reemco`,
    description: copy.blurb,
    alternates: { canonical: alternates.canonical, languages: alternates.languages },
  };
}

/** One baked server clock for this render; the row ages derive from it. */
function bakedNowMs(): number {
  return Date.now();
}

interface PriceDropRun {
  term: string;
  stages: LiveSearchStages | null;
}

export default async function PriceDrops() {
  const locale = await resolveRequestLocale();
  const copy = priceDropCopy(locale);
  const renderStartMs = bakedNowMs();

  // The same dead-lane and reachability reads every live serve path applies.
  const [retirement, unreachableLanes] = await Promise.all([
    readLaneRetirement(),
    readUnreachableLanes(),
  ]);

  const runs: PriceDropRun[] = await Promise.all(
    PRICE_DROP_QUERIES.map(async (term) => {
      try {
        const stages = await collectLiveResultsStagedAdmitted(term, {
          locale,
          retiredLanes: retirement.retired,
          readmittedLanes: retirement.readmitted,
        });
        return { term, stages };
      } catch {
        return { term, stages: null };
      }
    }),
  );

  // Paint only what this load actually answered. A run that could not start
  // (fail-closed admission) or finalized at its budget is an explicit null /
  // partial input, never a fabricated row.
  const snapshots: PriceDropSnapshot[] = await Promise.all(
    runs.map(async ({ term, stages }) => {
      if (!stages) return { query: term, snap: null };
      try {
        return { query: term, snap: await stages.final };
      } catch {
        return { query: term, snap: null };
      }
    }),
  );

  const listing = buildPriceDropListing(snapshots);

  // Keep the late hops alive behind the finished response so the run's
  // converged answer lands in the memo for the next request.
  after(async () => {
    await Promise.all(
      runs.map(async ({ stages }) => {
        if (!stages) return;
        try {
          await stages.allSettled;
        } catch {
          // A rejected tail must never surface as a failed render.
        }
      }),
    );
  });

  return (
    <div
      className="price-drop-viewport-reserve mx-auto w-full py-6"
      style={{
        maxWidth: "var(--rc-layout-max-w)",
        paddingInline: "var(--rc-gutter)",
      }}
    >
      <nav aria-label={copy.breadcrumb} className="rc-cat-crumb">
        <LocaleLink href="/">{copy.home}</LocaleLink>
        <span aria-hidden>/</span>
        <span>{copy.breadcrumb}</span>
      </nav>
      <header className="rc-cat-hero">
        <p className="rc-cat-kicker">
          <span className="rc-pulse" aria-hidden />
          {copy.kicker}
        </p>
        <h1>{copy.title}</h1>
        <p className="rc-cat-blurb">{copy.blurb}</p>
        <p className="rc-cat-live-note">{copy.method}</p>
        <p className="rc-cat-terms">
          {fill(copy.liveNote, { terms: PRICE_DROP_QUERIES.join(" · ") })}
        </p>
      </header>

      <PriceDropListingView
        listing={listing}
        locale={locale}
        nowMs={renderStartMs}
        unreachableLanes={unreachableLanes}
      />

      <nav aria-label={copy.browseCategories} className="rc-cat-other">
        <h2>{copy.browseCategories}</h2>
        <ul>
          {CATEGORY_SURFACES.map((surface) => (
            <li key={surface.slug}>
              <LocaleLink href={categoryHref(surface.slug)}>{surface.label[locale]}</LocaleLink>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
