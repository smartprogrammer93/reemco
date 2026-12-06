/**
 * REEA-1647 — the server-rendered `/price-drops` listing.
 *
 * This is a Server Component on purpose: the route awaits its live snapshots
 * and paints the markdown rows into the first HTML response. There is no
 * client-side fetch and no empty shell waiting for hydration. The one baked
 * clock (`nowMs`) comes from the page so every humanised age is derived from
 * the same server moment; this component never reads `Date.now()`.
 *
 * Honesty: the count line is folded from the rows this component actually
 * paints, never from the payload it could have painted. A zero shelf says so
 * in words and offers category/search paths out instead of a dead end.
 */
import LocaleLink from "@/components/LocaleLink";
import SafeProductImage from "@/components/SafeProductImage";
import StoresLine from "@/components/StoresLine";
import { fill, getStrings, type Locale } from "@/lib/i18n";
import { proxiedImageSrc } from "@/lib/image-proxy";
import { localizedAgeFor } from "@/lib/relative-time";
import {
  priceDropCopy,
  priceDropFigures,
  PRICE_DROP_BROWSE_CATEGORIES,
  type PriceDropItem,
  type PriceDropListing,
} from "@/lib/price-drops";

export interface PriceDropListingViewProps {
  listing: PriceDropListing;
  locale: Locale;
  /** The one server clock this render was baked with. */
  nowMs: number;
  /** Lanes the reachability record says this egress cannot reach. */
}

function EmptyState({
  title,
  body,
  locale,
}: {
  title: string;
  body: string;
  locale: Locale;
}) {
  const copy = priceDropCopy(locale);
  return (
    <div className="rc-pd-empty" role="status">
      <h2>{title}</h2>
      <p>{body}</p>
      <div className="rc-pd-actions">
        <LocaleLink href="/results">{copy.browseAll}</LocaleLink>
        <LocaleLink href="/c/phones">{PRICE_DROP_BROWSE_CATEGORIES.find((category) => category.slug === "phones")?.label[locale]}</LocaleLink>
      </div>
    </div>
  );
}

function DropRow({
  item,
  index,
  locale,
  nowMs,
}: {
  item: PriceDropItem;
  index: number;
  locale: Locale;
  nowMs: number;
}) {
  const copy = priceDropCopy(locale);
  const t = getStrings(locale);
  const figures = priceDropFigures(item, locale);
  const checked =
    item.checkedAtEpochMs != null ? localizedAgeFor(locale, item.checkedAtEpochMs, nowMs) : null;
  const thumb = proxiedImageSrc(item.image);
  const imageAlt = fill(t.productImageAlt, { x: item.title });

  return (
    <article className="rc-pd-row" key={`${item.productId}-${item.merchant}`}>
      <LocaleLink href={item.href} className="rc-pd-link" aria-label={item.title} />
      <span className="rc-pd-rank" aria-hidden>
        {String(index + 1).padStart(2, "0")}
      </span>
      <span className="rc-pd-thumb">
        <SafeProductImage src={thumb} alt={imageAlt} title={item.title} width={72} height={72} sizes="72px" />
      </span>
      <div className="rc-pd-main">
        <div className="rc-pd-headline">
          <span className="rc-pd-title" title={item.title}>
            <bdi>{item.title}</bdi>
          </span>
        </div>
        <div className="rc-pd-figures">
          <span className="rc-pd-price tabular">
            <bdi>{figures.current}</bdi>
          </span>
          <span className="rc-pd-was">
            {copy.wasLabel} <bdi>{figures.struck}</bdi>
          </span>
          <span className="rc-pd-save">
            ↓ {copy.saveLabel} <bdi>{figures.saved}</bdi>
          </span>
        </div>
        <div className="rc-pd-meta">
          <bdi className="lat">{item.merchant}</bdi>
          {item.crossMarket ? <span className="rc-pd-cross">{item.currency}</span> : null}
          {" · "}
          <span>{checked ?? t.dateUnknown}</span>
        </div>
      </div>
    </article>
  );
}

export default function PriceDropListingView({
  listing,
  locale,
  nowMs,
}: PriceDropListingViewProps) {
  const copy = priceDropCopy(locale);

  if (listing.status === "no-response") {
    return (
      <EmptyState title={copy.noResponseTitle} body={copy.noResponseBody} locale={locale} />
    );
  }
  if (listing.status === "empty") {
    return <EmptyState title={copy.emptyTitle} body={copy.emptyBody} locale={locale} />;
  }

  const retailers = listing.retailers.length;
  const countLine =
    listing.items.length === 1
      ? fill(copy.countOne, { m: retailers })
      : fill(copy.countLine, { n: listing.items.length, m: retailers });
  // REEA-1773 — the seed terms are plumbing; the page states one quiet
  // provenance line instead: how many Kuwait stores these rows come from and
  // when the newest of them was checked.
  const newestCheck = listing.items.reduce((max, item) => {
    const ms = item.checkedAtEpochMs ?? NaN;
    return Number.isFinite(ms) && ms > max ? ms : max;
  }, 0);
  return (
    <section className="rc-pd-section" aria-labelledby="price-drops-heading">
      <div className="rc-pd-status">
        <p className="rc-pd-count" id="price-drops-heading" role="status">
          {countLine}
        </p>
        <StoresLine
          stores={retailers}
          collectedAt={newestCheck > 0 ? new Date(newestCheck).toISOString() : undefined}
          nowMs={nowMs}
          locale={locale}
        />
        {listing.crossMarketFallback ? (
          <p className="rc-pd-note">{copy.crossMarketNote}</p>
        ) : null}
      </div>
      <div className="rc-pd-list">
        {listing.items.map((item, index) => (
          <DropRow
            key={`${item.productId}-${item.merchant}`}
            item={item}
            index={index}
            locale={locale}
            nowMs={nowMs}
          />
        ))}
      </div>
      {listing.totalDrops > listing.items.length ? (
        <p className="rc-pd-more">
          {fill(copy.moreDrops, { n: listing.totalDrops - listing.items.length })}
        </p>
      ) : null}
    </section>
  );
}
