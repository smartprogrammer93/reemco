import { Suspense, cache } from "react";
import LocaleLink from "@/components/LocaleLink";
import { after } from "next/server";
import type { Metadata } from "next";
import SearchForm from "@/components/SearchForm";
import HomeDiscoveryModules, { HomeDiscoverySkeleton } from "@/components/HomeDiscoveryModules";
import HomeStructuredData from "@/components/HomeStructuredData";
import ShareHomeButton from "@/components/ShareHomeButton";
import { collectLiveResultsStagedAdmitted } from "@/lib/collect/live-search";
import { collectHomeDiscovery } from "@/lib/collect/home-discovery";
// REEA-1078 S2 — dead-lane retirement for the chip pre-warm fan-outs.
import { readRetiredLanes } from "@/lib/collect/lane-health";
import { getTrendingChips } from "@/lib/trending-chips";
import { getStrings } from "@/lib/i18n";
import { resolveRequestLocale } from "@/lib/i18n-server";
import { localeAlternates } from "@/lib/locale-url";
import { HOME_MARKET } from "@/lib/market";
import { buildShareCard, shareCardMetadata } from "@/lib/social-card";
import { siteOrigin } from "@/lib/site-origin";
// REEA-1714 — carry the URL-borne probe tag from the landing page into search.
import { carriedProbe, withProbe } from "@/lib/probe-carry";
import "./surfaces.css";
// REEA-1395 — the app sheet is a hashed external asset referenced by one
// <link>; imported AFTER surfaces.css so the emitted link order keeps the
// pre-1395 cascade (globals last).
import "./globals.css";

/* Direction A "Shelf" home (REEA-1055 §3, REEA-1069): espresso hero with ONE
   search, then live discovery modules. Every module is populated from the
   same per-query live fan-out the results page runs — no bundled catalogue
   presented as live data. */
const EXAMPLES = ["iPhone 17 Pro", "WH-1000XM6", "Scope II keyboard"];

/**
 * REEA-1335 — one request-scoped home fan-out. `generateMetadata` needs the
 * same live answer the discovery modules paint (the preview must not assert a
 * price the home page is still collecting), so both callers share this cached
 * loader instead of running the retailer fan-out twice.
 */
const loadHomeData = cache(async (locale: string) => {
  // REEA-542 Bet C — chip row: position 1 stays curated (the deterministic QA
  // anchor); the remaining slots come from the last-24h top queries.
  const chips = await getTrendingChips(EXAMPLES);
  // REEA-437 — pre-resolve every rendered chip behind the homepage response:
  // each query gets the SAME live per-query fan-out the results page runs.
  // REEA-1078 S2 — the pre-warm runs obey the same dead-lane retirement set.
  // REEA-1133 — bounded FAIL-CLOSED admission; a denied run resolves with the
  // honest pending shell and is deferred behind the response.
  const retiredLanes = await readRetiredLanes();
  const runs = await Promise.all(
    chips.map(async (c) => ({
      query: c.query,
      stages: await collectLiveResultsStagedAdmitted(c.query, { retiredLanes }),
    })),
  );
  // REEA-1070 AC1 — those SAME runs are the live source for the home
  // discovery modules below. No bundled catalogue and no second round of
  // retailer requests.
  const discovery = collectHomeDiscovery(runs);
  return { chips, runs, discovery, locale };
});

/**
 * REEA-448 G1 — the home <title>/description pair localizes with the session,
 * like the /results templates already do (REEA-400).
 *
 * REEA-1321 — the home page had NO canonical at all and no alternates, so a
 * crawler could not tell which locale URL was canonical. It is self-canonical
 * per locale (/ for EN, /ar for AR) with the reciprocal en/ar/x-default set.
 *
 * REEA-1335 — AC-2/AC-7: the same head now also carries the share-preview
 * card and the Organization/WebSite JSON-LD (rendered by HomeStructuredData
 * in the page body). The preview's price is derived from the same live
 * discovery answer the modules paint.
 */
export async function generateMetadata(): Promise<Metadata> {
  const locale = await resolveRequestLocale();
  const t = getStrings(locale);
  const origin = siteOrigin();
  const alternates = localeAlternates({ locale, origin, path: "/" });
  const { runs, discovery } = await loadHomeData(locale);
  // Await the same discovery promise the page streams; the run finals are
  // then already settled, so this fold adds no second retailer hop.
  await discovery;
  const snapshots = await Promise.all(
    runs.map(async (run) => {
      try {
        return await run.stages.final;
      } catch {
        return null;
      }
    }),
  );
  const offers = snapshots.flatMap((snap) =>
    (snap?.products ?? []).flatMap((product) => product.offers ?? []),
  );
  const card = buildShareCard({
    surface: "home",
    locale,
    origin,
    canonicalUrl: alternates.canonical,
    name: t.homeTitle,
    offers,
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
  // REEA-1714 — the probe tag is read from THIS request's URL only; it is
  // handed to the hero form and the suggestion links so a tagged landing page
  // stays tagged through the search flow. It never reaches the canonical /
  // hreflang / share card built above (AC4).
  const params = await searchParams;
  const probe = carriedProbe(params.probe);
  // REEA-279 — hero chrome from the static table; EXAMPLES stay the real
  // query strings shoppers type, so they are content, not chrome.
  const locale = await resolveRequestLocale();
  const t = getStrings(locale);
  const origin = siteOrigin();
  const { chips, runs, discovery } = await loadHomeData(locale);
  // REEA-1292 — one baked dateline for the masthead; server render only.
  const datelineTime = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Kuwait",
    hour12: false,
  }).format(new Date());
  after(async () => {
    await Promise.all(runs.map((r) => r.stages.allSettled));
  });
  return (
    <>
      {/* REEA-1335 AC-7 — Organization + WebSite/SearchAction, server-rendered. */}
      <HomeStructuredData origin={origin} />
      {/* REEA-1358 H-02 — the dateline is provenance, so it gets its own
          24px strip under the header at 375 (the header carries it at 1280,
          spec §3.2). One baked server clock, never a client-side Date. */}
      <div className="rc-dateline-strip">
        KUWAIT · KWD · {t.datelineLive} {datelineTime}
      </div>
      <section className="rc-hero">
        <div className="rc-hero-inner">
          <div className="rc-masthead-top">
            <span className="rc-kicker">{t.kicker}</span>
            <ShareHomeButton locale={locale} origin={origin} />
          </div>
          <h1>
            {t.heroLead} <span className="hero-accent">{t.heroAccent}</span>
            {t.heroTail}
          </h1>
          <p className="lead">{t.heroSub}</p>
          {/* REEA-1358 H-04 — label 10px mono + 6px gap above the 52px field. */}
          <div className="rc-hero-search-card">
            <span className="rc-search-label">{t.searchMarketLabel}</span>
            <SearchForm variant="hero" locale={locale} probe={probe} />
          </div>
          <div className="rc-suggestions">
            {chips.map((c) => (
              <LocaleLink
                key={c.query}
                href={withProbe(`/results?q=${encodeURIComponent(c.query)}`, probe)}
                className="rc-suggestion"
              >
                <bdi>{c.label}</bdi>
              </LocaleLink>
            ))}
          </div>
        </div>
      </section>
      <div className="rc-page w-full">
        <p className="rc-home-caption">{t.heroCaption}</p>
        {/* REEA-1070 AC1 — the live discovery modules stream in behind the
            hero. The fallback is the loading state; the resolved data carries
            live / empty / no-response per module so the UI never invents
            merchandise. */}
        <Suspense fallback={<HomeDiscoverySkeleton locale={locale} />}>
          <HomeDiscoveryModules discovery={discovery} locale={locale} />
        </Suspense>
      </div>
    </>
  );
}
