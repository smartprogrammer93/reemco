import ResultsPage from "@/app/results/page";
import { sanitizeSearchQuery, sanitizePage } from "@/lib/search-params";
import { siteOrigin } from "@/lib/site-origin";
import { localeAlternates } from "@/lib/locale-url";
import { resolveRequestLocale } from "@/lib/i18n-server";
import { getStrings } from "@/lib/i18n";
import { buildResultsMeta } from "@/lib/results-meta";
import { buildQueryShareCard, shareCardMetadata } from "@/lib/social-card";
import type { Metadata } from "next";
// REEA-1395 — explicit external app sheet on the /search entry (the body is
// the shared ResultsPage, whose import is deduped with this one).
import "../globals.css";

type SearchParams = Promise<{ [key: string]: string | string[] | undefined }>;

/**
 * REEA-1168 AC-3 — /search?q= renders the same live path as /results?q=, so it
 * advertises the ONE canonical shape (/results?q=) instead of competing with
 * it in the index. The page body itself is the shared ResultsPage component.
 *
 * REEA-1321 — the canonical stays locale-scoped: an Arabic session (/ar/search
 * or a bare /search under rc_locale=ar) canonicalises to /ar/results?q=… and
 * carries the reciprocal en/ar/x-default alternates, never the bare EN URL.
 */
export async function generateMetadata({
  searchParams,
}: {
  searchParams: SearchParams;
}): Promise<Metadata> {
  const params = await searchParams;
  const query = sanitizeSearchQuery(params.q) ?? "";
  const page = sanitizePage(params.page);
  const queryPart = query ? `?q=${encodeURIComponent(query)}` : "";
  const pagePart = page > 1 ? `${queryPart ? "&" : "?"}page=${page}` : "";
  const locale = await resolveRequestLocale(query || undefined);
  const alternates = localeAlternates({
    locale,
    origin: siteOrigin(),
    path: "/results",
    search: `${queryPart}${pagePart}`,
  });
  // REEA-1398 — /search is the duplicate address of /results?q= and can be
  // shared too, so it carries the same query-scoped OG/Twitter set; its
  // og:url is the canonical /results URL, never the duplicate /search one.
  const meta = buildResultsMeta({ query, country: null, locale });
  const card = buildQueryShareCard({
    locale,
    origin: siteOrigin(),
    canonicalUrl: alternates.canonical,
    title: meta.title,
    description: meta.description,
    name: query || getStrings(locale).allProducts,
  });
  return {
    title: meta.title,
    description: meta.description,
    alternates: { canonical: alternates.canonical, languages: alternates.languages },
    // Every query is its own URL, so an indexable /results would mint an
    // unbounded set of thin pages. The page stays crawlable (follow) so the
    // product links inside it are discovered; the sitemap no longer submits it.
    robots: { index: false, follow: true },
    ...shareCardMetadata(card),
  };
}

// Match the /results segment so both addresses stay on one live path (REEA-114).
// Same execution ceiling as /results (REEA-391): the /search address runs the
// identical staged live-collection walk, so its ceiling must cover it too.
export const dynamic = "force-dynamic";
export const maxDuration = 45;

/* /search?q= is a valid address for the canonical /results?q= page; it renders
   the same server-collection path so both addresses stay valid. */
export default function SearchPage({ searchParams }: { searchParams: SearchParams }) {
  return <ResultsPage searchParams={searchParams} />;
}
