/**
 * REEA-1335 — the server-rendered share-preview contract.
 *
 * Every share of this site used to land as a bare link: the served head carried
 * no `og:`/`twitter:` tags and the social image assets were gone, so WhatsApp
 * had no title, description or image to build a preview from. This module is
 * the ONE copy/tag builder behind the home, category and product surfaces (and
 * the `/api/og` card renderer). It is pure: no clock, no I/O, no React — the
 * caller passes the painted offer set, the request's baked clock and the
 * serving origin.
 *
 * Honesty rules (the same ones the visible surface runs):
 *  - an amount is asserted only when the painted shelf holds a live offer that
 *    carries its own observation stamp (a catalog seed is an identity hint, not
 *    evidence); pending/empty shelves say "Collecting live prices" instead;
 *  - the headline is the SAME projection the hero/offer table uses
 *    (`pdpHeadlineClaim` for the PDP, the in-stock headline for a shelf), so
 *    the preview can never advertise a price the page does not show;
 *  - the effective figure is composed with the same was-price/coupon evidence
 *    the page prints, never a second subtraction;
 *  - AR keeps the amount in an LTR isolate followed by د.ك (REEA-1328).
 */
import type { CountryCode } from "@/lib/country";
import { formatKWD, formatPrice } from "@/lib/format";
import { checkedAgeLabel, fill, getStrings, type Locale } from "@/lib/i18n";
import {
  headlineOfferFor,
  isCrossMarketOffer,
  sortOffersByMarket,
} from "@/lib/market";
import { dedupeRetailerOfferRows, distinctRetailerCount } from "@/lib/offer-rows";
import { pdpHeadlineClaim } from "@/lib/pdp-click-seed";
import {
  bestCouponForOffer,
  composePrice,
  realCouponsFor,
} from "@/lib/price-composition";
import { ageSeconds } from "@/lib/relative-time";
// REEA-1178 AC3 — the same comparable-evidence predicate the visible headline
// uses; a flagged outlier must not become the card spread minimum.
import { isPossibleMismatchOffer } from "@/lib/sanity-verdict";
import type { Coupon, PriceOffer } from "@/types/product";

/** The three surfaces this ticket wires. */
export type ShareSurface = "product" | "category" | "home";

export interface ShareCardArgs {
  surface: ShareSurface;
  locale: Locale;
  /** Absolute serving origin, no trailing slash (lib/site-origin.ts). */
  origin: string;
  /** The canonical URL the page self-references (no `o=` seed). */
  canonicalUrl: string;
  /** Product name / category label / home title. */
  name: string;
  /** The offer set the page's own hero/table paints. */
  offers: readonly PriceOffer[];
  /** The page's own coupons (for the effective-price composition). */
  coupons?: readonly Coupon[];
  /** The market the surface speaks for (null = ALL). */
  scope: CountryCode | null;
  /** One baked server render clock (the page's own value). */
  nowMs: number;
  /**
   * The PDP only paints rows that carry their own observation stamp
   * (REEA-1192); the shelf surfaces are already stamped. Default false.
   */
  requireStamp?: boolean;
}

export interface ShareCard {
  /** `og:title` / `twitter:title`. */
  title: string;
  /** `og:description` / `twitter:description`. */
  description: string;
  /** The canonical URL this card describes (no `o=` seed). */
  canonicalUrl: string;
  /** Absolute `/api/og` card URL for this render. */
  imageUrl: string;
  imageAlt: string;
  /** `product` on a PDP, `website` on home/category (AC-1/AC-2). */
  ogType: "product" | "website";
  /** `en_KW` / `ar_KW` (AC-6). */
  ogLocale: string;
  /** Localized site name for og:site_name. */
  siteName: string;
  /** True when the card asserts a live amount. */
  hasPrice: boolean;
  /** The asserted effective figure, when there is one (for tests/probes). */
  bestPrice: { value: number; currency: string } | null;
}

/** True when this row carries the moment it was observed. */
function hasStamp(offer: PriceOffer): boolean {
  return typeof offer.collectedAt === "string" && offer.collectedAt !== "";
}

/** The effective "you pay" figure for one row, exactly as the page composes it:
 *  the served composition first, then the page's own was-price/coupon pass. */
function effectiveOf(
  offer: PriceOffer,
  coupons: readonly Coupon[],
): number | null {
  const coupon = coupons.length > 0 ? bestCouponForOffer(offer, coupons) : null;
  const composition =
    offer.priceComposition ??
    composePrice({
      price: offer.price,
      currency: offer.currency,
      wasPrice: offer.wasPrice,
      coupon,
    }).priceComposition;
  const value = composition.effective ?? composition.listed;
  return Number.isFinite(value) ? Math.max(0, value) : null;
}

/**
 * Build the share card for one surface render.
 *
 * Returns a pending card (no amount, "Collecting live prices") when the
 * painted set holds no claimable live offer.
 */
/** The asserted price label in the offer's own currency. KWD uses the site's
 *  KD / د.ك convention (AR amount isolated then د.ك); a foreign currency keeps
 *  its own Intl stamp so a cross-market-only PDP never labels EGP as KD. */
function priceLabel(value: number, currency: string, locale: Locale): string {
  const code = (currency || "KWD").trim().toUpperCase();
  if (code === "KWD") {
    return locale === "ar"
      ? `\u2066${formatKWD(value)}\u2069 د.ك`
      : `KD ${formatKWD(value)}`;
  }
  // Intl stamps a NBSP between the code and the amount; normalise it so the
  // tag copy and the rendered card use one stable space.
  const native = formatPrice(value, code, locale).replace(/\u00a0/g, " ");
  return locale === "ar" ? `\u2066${native}\u2069` : native;
}

export function buildShareCard(args: ShareCardArgs): ShareCard {
  const t = getStrings(args.locale);
  const origin = args.origin.replace(/\/+$/, "");
  const scope = args.scope;
  const name = args.name.trim();
  const pendingTitle = fill(t.ogTitlePending, { title: name });

  // Same row projection the visible surface runs: market order first, then one
  // row per distinct retailer offer (REEA-1162).
  const rows = dedupeRetailerOfferRows(
    sortOffersByMarket(args.offers, null, scope),
  ).filter(
    (o) =>
      Number.isFinite(o.price) &&
      o.price > 0 &&
      (o.currency ?? "").trim() !== "" &&
      (!args.requireStamp || hasStamp(o)),
  );

  const claimable = rows.filter(
    (o) => o.inStock && !isCrossMarketOffer(o, scope),
  );
  const coupons = realCouponsFor(args.coupons ?? [], args.offers);

  // PDP headline = the hero's ONE claim (in-stock wins, disclosed OOS reference
  // last). Shelf surfaces assert their cheapest in-stock offer.
  const headline =
    args.surface === "product"
      ? pdpHeadlineClaim(rows, scope).best
      : headlineOfferFor(claimable, scope) ??
        pdpHeadlineClaim(rows, scope).best;

  const effective = headline ? effectiveOf(headline, coupons) : null;
  const hasPrice =
    headline !== null &&
    effective !== null &&
    Number.isFinite(effective) &&
    effective > 0;

  // The price spread is a KWD-market statement: only the comparable,
  // in-market KWD rows contribute, and only when at least two retailers are
  // priced. A foreign-only product has no KWD spread to state.
  const headlineCurrency = headline ? headline.currency.trim().toUpperCase() : "";
  const priced =
    headlineCurrency === "KWD"
      ? claimable
          .filter((offer) => !isPossibleMismatchOffer(offer))
          .filter((offer) => offer.currency.trim().toUpperCase() === "KWD")
          .map((offer) => effectiveOf(offer, coupons))
          .filter((v): v is number => v !== null && v > 0)
          .sort((a, b) => a - b)
      : [];
  const min = priced.length > 1 ? priced[0] : null;
  const max = priced.length > 1 ? priced[priced.length - 1] : null;
  // The retailer count describes the SAME row set the page renders (including
  // the labelled cross-market rows), so it cannot disagree with the hero's
  // "N retailers answered" line.
  const retailers = distinctRetailerCount(rows);
  const age = headline ? ageSeconds(headline.collectedAt, args.nowMs) : null;

  const pendingDescription = t.ogCollecting;

  let title: string;
  let description: string;
  if (!hasPrice || effective === null) {
    title = pendingTitle;
    description = pendingDescription;
  } else {
    const priceText = priceLabel(effective, headlineCurrency, args.locale);
    // A home card is a branded surface, not a single product: keep the branded
    // title and carry the asserted figure in the description instead of
    // pretending one product names the whole home page.
    title =
      args.surface === "home"
        ? t.homeTitle
        : fill(t.ogTitleWithPrice, { title: name, price: priceText });

    const ageText = age === null ? null : checkedAgeLabel(args.locale, age);
    const n = String(retailers);
    if (min !== null && max !== null && max > min) {
      description = fill(t.ogDescription, {
        n,
        age: ageText ?? "",
        min: priceLabel(min, "KWD", args.locale),
        max: priceLabel(max, "KWD", args.locale),
      });
    } else if (retailers <= 1) {
      description = fill(t.ogDescriptionOne, { age: ageText ?? "" });
    } else {
      description = fill(t.ogDescriptionNoSpread, { n, age: ageText ?? "" });
    }
    // A missing age must not leave a dangling separator ("·  ·").
    description = description
      .replace(/\s*·\s*·\s*/g, " · ")
      .replace(/\s*·\s*$/, "")
      .replace(/^\s*·\s*/, "")
      .trim();
  }

  // The card URL is deterministic for this render: every asserted figure (or
  // the pending state) is encoded, so the image can never disagree with the
  // title/description. `age` is quantised to minutes to keep the URL stable
  // within a collection minute; `cur` keeps a foreign figure in its currency.
  const params = new URLSearchParams();
  params.set("lang", args.locale);
  params.set("s", args.surface);
  params.set("name", name);
  params.set("n", String(retailers));
  if (hasPrice && effective !== null) {
    // KWD carries three decimals (KD 13.900): rounding the card figure to two
    // turned KD 419.905 into KD 419.91 in the share image. Other currencies
    // keep their own minor unit.
    const decimals = (headlineCurrency || "KWD").trim().toUpperCase() === "KWD" ? 3 : 2;
    params.set("price", String(Number(effective.toFixed(decimals))));
    params.set("cur", headlineCurrency || "KWD");
    if (min !== null) params.set("min", String(Number(min.toFixed(decimals))));
    if (max !== null) params.set("max", String(Number(max.toFixed(decimals))));
    params.set("age", String(age === null ? -1 : Math.floor(age / 60)));
  }
  const imageUrl = `${origin}/api/og?${params.toString()}`;

  return {
    title,
    description,
    canonicalUrl: args.canonicalUrl,
    imageUrl,
    imageAlt: fill(t.ogImageAlt, { title: name }),
    ogType: args.surface === "product" ? "product" : "website",
    ogLocale: args.locale === "ar" ? "ar_KW" : "en_KW",
    siteName: t.ogSiteName,
    hasPrice,
    bestPrice:
      hasPrice && headline !== null && effective !== null
        ? { value: effective, currency: headline.currency.trim().toUpperCase() }
        : null,
  };
}

/**
 * REEA-1398 — the `/results` share card.
 *
 * A query page cannot await the live fan-out inside `generateMetadata`: the
 * head is emitted before the streamed shelf, so blocking on the collection
 * would cost the first-card budget this batch protects. The card therefore
 * asserts NO amount — it reuses the existing `/api/og` pending state
 * ("Collecting live prices") and carries the query in the title, description
 * and image name instead. Canonical URL, locale and site name come from the
 * same helpers the home/category/PDP cards use, so the tag set stays
 * comparable without inventing a second image service.
 */
export interface QueryShareCardArgs {
  locale: Locale;
  /** Absolute serving origin, no trailing slash (lib/site-origin.ts). */
  origin: string;
  /** Self-referencing canonical for this locale (no viewer filter params). */
  canonicalUrl: string;
  /** Query/locale-scoped SEO title (buildResultsMeta). */
  title: string;
  /** Query/locale-scoped description (buildResultsMeta). */
  description: string;
  /** The query text painted on the card image; empty → market label. */
  name: string;
}

export function buildQueryShareCard(args: QueryShareCardArgs): ShareCard {
  const t = getStrings(args.locale);
  const origin = args.origin.replace(/\/+$/, "");
  const name = args.name.trim() === "" ? t.allProducts : args.name.trim();
  const params = new URLSearchParams();
  params.set("lang", args.locale);
  params.set("s", "results");
  params.set("name", name);
  return {
    title: args.title,
    description: args.description,
    canonicalUrl: args.canonicalUrl,
    imageUrl: `${origin}/api/og?${params.toString()}`,
    imageAlt: fill(t.ogImageAlt, { title: name }),
    ogType: "website",
    ogLocale: args.locale === "ar" ? "ar_KW" : "en_KW",
    siteName: t.ogSiteName,
    hasPrice: false,
    bestPrice: null,
  };
}

export interface BrandShareCardArgs {
  surface: "home" | "department" | "category" | "store";
  locale: Locale;
  origin: string;
  canonicalUrl: string;
  /** The page's own localized title (og:title and the card's name line). */
  name: string;
  /** The page's own localized description (og:description). */
  description: string;
  /** A short, already-localized line printed under the name on the card. */
  line?: string;
}

/**
 * The branded share card for a browse surface: home, a department, a category
 * or a store page.
 *
 * These pages have no single product to price, so the card carries the site's
 * own mark, its tagline and the page's name — no "live" claim and no LIVE
 * badge, because prices are checked at each store on a schedule. The line is
 * passed in from the page's own data (the counts its metadata already read),
 * so `generateMetadata` never adds a second catalog read: that read pushed
 * TTFB out on the home page the last time it was tried.
 */
export function buildBrandShareCard(args: BrandShareCardArgs): ShareCard {
  const t = getStrings(args.locale);
  const origin = args.origin.replace(/\/+$/, "");
  const name = args.name.trim();
  const params = new URLSearchParams();
  params.set("lang", args.locale);
  params.set("s", args.surface);
  params.set("name", name);
  if (args.line && args.line.trim() !== "") params.set("line", args.line.trim());
  return {
    title: name,
    description: args.description.trim(),
    canonicalUrl: args.canonicalUrl,
    imageUrl: `${origin}/api/og?${params.toString()}`,
    imageAlt: fill(t.ogBrandImageAlt, { title: name }),
    ogType: "website",
    ogLocale: args.locale === "ar" ? "ar_KW" : "en_KW",
    siteName: t.ogSiteName,
    hasPrice: false,
    bestPrice: null,
  };
}

/**
 * Map a share card onto Next's metadata objects.
 *
 * `og:type=product` is a valid Open Graph type but is not in Next's input
 * union; the renderer validates it through an exhaustive switch and throws
 * `Invalid OpenGraph type: product`. The PDP therefore omits `type` here and
 * emits the spec's `og:type=product` as a hoisted `<meta>` tag from the page
 * body (server-rendered, no client JS). Home/category use the supported
 * `website` value through the metadata API.
 */
export function shareCardMetadata(card: ShareCard): {
  openGraph: Record<string, unknown>;
  twitter: Record<string, unknown>;
} {
  return {
    openGraph: {
      ...(card.ogType === "website" ? { type: "website" } : {}),
      title: card.title,
      description: card.description,
      url: card.canonicalUrl,
      siteName: card.siteName,
      locale: card.ogLocale,
      images: [
        {
          url: card.imageUrl,
          width: 1200,
          height: 630,
          type: "image/png",
          alt: card.imageAlt,
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: card.title,
      description: card.description,
      images: [
        {
          url: card.imageUrl,
          width: 1200,
          height: 630,
          type: "image/png",
          alt: card.imageAlt,
        },
      ],
    },
  };
}

/** AC-7 — Organization node (name, url, logo) for the home page. */
export function buildOrganizationJsonLd(origin: string): Record<string, unknown> {
  const base = origin.replace(/\/+$/, "");
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: "Reemco",
    url: base,
    logo: {
      "@type": "ImageObject",
      url: `${base}/og/reemco-mark.png`,
      width: 512,
      height: 512,
    },
  };
}

/** AC-7 — WebSite node with the SearchAction that targets the live results
 *  surface (never the `/search` duplicate). */
export function buildWebsiteJsonLd(origin: string): Record<string, unknown> {
  const base = origin.replace(/\/+$/, "");
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: "Reemco",
    url: base,
    inLanguage: ["en", "ar"],
    potentialAction: {
      "@type": "SearchAction",
      target: {
        "@type": "EntryPoint",
        urlTemplate: `${base}/results?q={search_term_string}`,
      },
      "query-input": "required name=search_term_string",
    },
  };
}
