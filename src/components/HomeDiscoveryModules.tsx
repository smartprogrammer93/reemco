import Image from "next/image";
import LocaleLink from "@/components/LocaleLink";
import { formatKwdLabel, formatPrice, toKwdNumeric } from "@/lib/format";
import { HOME_MARKET, marketName, offerMarket } from "@/lib/market";
import { isProxiedImageSrc, proxiedImageSrc } from "@/lib/image-proxy";
import ProxyRetryImage from "@/components/ProxyRetryImage";
import { localizedAgeFor } from "@/lib/relative-time";
import { fill, getStrings, type Locale } from "@/lib/i18n";
import {
  HOME_DISCOVERY_COPY,
  type HomeCategory,
  type HomeDiscovery,
  type HomePriceDrop,
  type HomeRetailer,
} from "@/lib/home-discovery";

/**
 * REEA-1069 — Direction A "Shelf" home discovery modules (REEA-1055 §3, AC1).
 *
 * Data comes ONLY from the live per-query fan-out the home page starts
 * (`collectHomeDiscovery` over the same runs the chip pre-warm uses). There
 * is no bundled catalogue: the retailer strip is this load's own responder
 * truth, price-drop rows are offers that carried a real compare-at price,
 * categories are the fixed browse taxonomy (navigation only — REEA-1323
 * removed the per-category count), and the method band states the
 * live run's own provenance.
 *
 * Every module has an explicit loading / empty / no-response state. A calm
 * designed line replaces invented merchandise. Partial runs stay visible
 * with a neutral inline note instead of blanking the modules.
 *
 * REEA-1358 — the home composition follows the REEA-1287 §4.1 geometry: a
 * 2×3 retailer pulse (6 cells) at 375 and 6 cells across at 1280, three 72px
 * price-drop ledger rows, and drops + category index sharing one 1.4fr/1fr
 * 56px-gap section at 1280. The strip keeps reporting the run's own truth:
 * the checked-but-not-shown count rides the module note instead of a ninth
 * cell that broke the specified grid.
 */

/** H-05: six cells is the whole grid at 375 (2 rows × 3) and at 1280. */
const PULSE_CELLS = 6;

function CalmLine({ title, note }: { title: string; note?: string }) {
  return (
    <div className="rc-module-empty">
      <span className="title">{title}</span>
      {note ? <span className="note">{note}</span> : null}
    </div>
  );
}

function RetailerStrip({
  module,
  locale,
}: {
  module: HomeDiscovery["retailerStrip"];
  locale: Locale;
}) {
  const copy = HOME_DISCOVERY_COPY[locale];
  const t = getStrings(locale);
  if (module.status === "no-response") return <CalmLine title={copy.noResponseModule} />;
  if (module.items.length === 0) return <CalmLine title={copy.emptyRetailer} />;
  // The live fan-out queries 23 adapters. The strip is the designed 2×3
  // glanceable grid (6 cells), matching the target sheet: five named
  // coverage-order leaders plus one checked-but-not-shown summary cell.
  // Every cell carries an icon + text label, never a colour-only dot.
  const shown = module.items.slice(0, PULSE_CELLS - 1);
  const rest = module.items.length - shown.length;
  return (
    <div className="rc-retailer-strip">
      {shown.map((r: HomeRetailer) => (
        <div className="rc-retailer" key={r.merchant}>
          <bdi className="logo lat">{r.merchant}</bdi>
          <span className={`rc-retailer-status${r.state === "live" ? " is-live" : ""}`}>
            <span className="rc-retailer-icon" aria-hidden>
              <svg viewBox="0 0 12 12" width={10} height={10} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
                {r.state === "live" ? (
                  <path d="m1.5 6.2 3 3L10.5 3" />
                ) : (
                  <>
                    <circle cx="6" cy="6" r="4.6" />
                    <path d="M6 3.6v3.2M6 8.6h.01" />
                  </>
                )}
              </svg>
            </span>
            <span>{r.state === "live" ? copy.liveLabel : copy.noResponseLabel}</span>
          </span>
        </div>
      ))}
      {rest > 0 ? (
        <div className="rc-retailer rc-retailer-more">
          <span className="logo">{t.retailersMoreShort.replace("{n}", String(rest))}</span>
          <span className="rc-retailer-status">
            <span className="rc-retailer-icon" aria-hidden>
              <svg viewBox="0 0 12 12" width={10} height={10} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
                <path d="m1.5 6.2 3 3L10.5 3" />
              </svg>
            </span>
            <span>{t.homeChecked}</span>
          </span>
        </div>
      ) : null}
    </div>
  );
}

function PriceDrops({
  module,
  locale,
  nowMs,
}: {
  module: HomeDiscovery["priceDrops"];
  locale: Locale;
  nowMs: number;
}) {
  const copy = HOME_DISCOVERY_COPY[locale];
  const t = getStrings(locale);
  if (module.status === "no-response") return <CalmLine title={copy.noResponseModule} />;
  if (module.items.length === 0) {
    return (
      <CalmLine
        title={copy.emptyPriceDrops}
        note={t.homeDropsEmptyNote}
      />
    );
  }
  // REEA-1719 item 4 AC4 — Kuwait-market drops lead. The home fan-out returns
  // every market it reached; a Kuwait-first partition keeps the module on the
  // site's own market whenever this load found a local markdown, and any
  // cross-market row that still paints carries its real market chip. No label
  // is invented: the market comes from the offer's own currency.
  const orderedDrops = [
    ...module.items.filter((d) => offerMarket(d.currency) === HOME_MARKET),
    ...module.items.filter((d) => offerMarket(d.currency) !== HOME_MARKET),
  ];
  // H-06 — exactly three 72px ledger rows. The row is a whole-row link with
  // a 72px product thumb, and the visible text sits on three separate tracks:
  // headline (title + LIVE stamp), price, then status + savings delta. Each
  // track is sized to its font box, so the status/price/delta text rects
  // cannot intersect at 375 or 1280 in EN/AR (the sign-off reopen measured
  // 5px/4px text-box overlaps in the previous four-track stack).
  return (
    <div className="rc-drop-grid">
      {orderedDrops.slice(0, 3).map((d: HomePriceDrop, i) => {
        // REEA-1719 item 4 AC2 — the primary line is KWD only. A foreign
        // storefront's own figure moves to the meta line with its merchant and
        // age ("SAR 4,999.00 · Nahdi · 1 min ago"), so the KWD site never
        // leads with SAR and nothing is silently rewritten.
        const market = offerMarket(d.currency);
        const foreign = market != null && market !== HOME_MARKET;
        const kwd = toKwdNumeric(d.currentPrice, d.currency);
        const price = formatKwdLabel(kwd, locale);
        const original = foreign ? formatPrice(d.currentPrice, d.currency, locale) : null;
        const saved = formatKwdLabel(toKwdNumeric(d.savings.amount, d.savings.currency), locale);
        const checked =
          d.checkedAtEpochMs != null ? localizedAgeFor(locale, d.checkedAtEpochMs, nowMs) : null;
        // REEA-1128 — the drop thumb follows the same proxied-source policy as
        // the results card (Shopify photos go through our origin).
        const thumb = proxiedImageSrc(d.image);
        // §2.5 — no fetched image means a monogram tile, never a stock photo.
        const monogram = d.title
          .split(/\s+/)
          .filter(Boolean)
          .slice(0, 2)
          .map((w) => w[0])
          .join("")
          .toUpperCase();
        // §4 item 1 — descriptive, locale-aware alt on every drop thumb.
        const imageAlt = fill(t.productImageAlt, { x: d.title });
        return (
          <article className="rc-drop-card" key={`${d.productId}-${d.merchant}`}>
            {/* REEA-1363 44px floor: the whole 72px row is the target, so the
                title text can stay a 16px line without shrinking the hit area. */}
            <LocaleLink href={d.href} className="rc-drop-link" aria-label={d.title} />
            <span className="rc-drop-rank" aria-hidden>
              {String(i + 1).padStart(2, "0")}
            </span>
            <span className="rc-drop-thumb">
              {thumb ? (
                isProxiedImageSrc(thumb) ? (
                  <ProxyRetryImage src={thumb} alt={imageAlt} width={72} height={72} />
                ) : (
                  <Image
                    src={thumb}
                    alt={imageAlt}
                    width={72}
                    height={72}
                    sizes="72px"
                    unoptimized
                    referrerPolicy="no-referrer"
                  />
                )
              ) : (
                <span className="rc-drop-monogram" role="img" aria-label={imageAlt}>{monogram}</span>
              )}
            </span>
            <div className="rc-drop-main">
              <div className="rc-drop-headline">
                <span className="name" title={d.title}>
                  <bdi>{d.title}</bdi>
                </span>
                <span className="rc-drop-live">
                  <span className="rc-status-sq" aria-hidden />
                  {copy.liveLabel}
                </span>
                {/* REEA-1719 item 4 AC4 — an explicit market chip on any
                    cross-market row (real currency-derived label). */}
                {foreign && market ? (
                  <span className="rc-drop-market">
                    <bdi>
                      {market === "SA" ? t.filterSaudi : market === "EG" ? t.countryEG : marketName(market, locale)}
                    </bdi>
                  </span>
                ) : null}
              </div>
              <div className="price tabular" data-drop-price="kwd">
                <bdi>{price}</bdi>
              </div>
              <div className="rc-drop-foot">
                <span className="rc-drop-checked">
                  {original ? <bdi className="lat">{original}</bdi> : null}
                  {original ? " · " : null}
                  <bdi className="lat">{d.merchant}</bdi>
                  {" · "}
                  <span>{checked ?? t.dateUnknown}</span>
                </span>
                <span className="drop">
                  ↓ <bdi>{saved}</bdi>
                </span>
              </div>
            </div>
          </article>
        );
      })}
    </div>
  );
}

function Categories({
  module,
  locale,
}: {
  module: HomeDiscovery["categories"];
  locale: Locale;
}) {
  const copy = HOME_DISCOVERY_COPY[locale];
  // REEA-1268 D-2 — this module is the browse taxonomy, not a merchandise
  // module: the eight `/c/<slug>` links stay available even when the home
  // fan-out could not answer, because each category page runs its own live
  // collection. REEA-1323 — no count is painted: the home fan-out runs the
  // chip queries, not these eight category collections, so the tally would
  // describe a different shelf than the link opens.
  if (module.items.length === 0) return <CalmLine title={copy.emptyCategories} />;
  return (
    <div className="rc-cat-grid">
      {module.items.map((c: HomeCategory) => (
        <LocaleLink className="rc-cat" href={c.href} key={c.id}>
          <span>{c.label[locale]}</span>
          <svg className="rc-icon-dir" width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M5 12h14M13 6l6 6-6 6" />
          </svg>
        </LocaleLink>
      ))}
    </div>
  );
}

/**
 * REEA-1542 — a coverage counter is a proof point only when it is non-zero.
 *
 * The band sits under a hero that promises "Prices, coupons and stock", so a
 * "0 coupons collected across retailers" line argues against the promise it is
 * meant to prove. A zero stays honest and stays reported where it changes a
 * decision (`/api/metrics/weekly`); it is just not painted as a shopper proof
 * line. Every counter in the band routes through `CoveragePoint`, so the rule
 * is one predicate rather than a per-line special case: coupons, offers and
 * retailers answered all disappear at 0 and all render their real value at ≥1.
 *
 * Non-count claims (the affiliate disclosure) are not coverage counters and
 * keep rendering.
 */
export function coveragePointVisible(count: number): boolean {
  return Number.isFinite(count) && count > 0;
}

function CoveragePoint({
  count,
  children,
  ...liProps
}: { count: number; children: React.ReactNode } & React.LiHTMLAttributes<HTMLLIElement>) {
  if (!coveragePointVisible(count)) return null;
  return (
    <li {...liProps}>
      <svg className="tick" width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="m4 12.5 5 5L20 6.5" />
      </svg>
      {children}
    </li>
  );
}

function MethodBand({ discovery, locale }: { discovery: HomeDiscovery; locale: Locale }) {
  const copy = HOME_DISCOVERY_COPY[locale];
  const t = getStrings(locale);
  const band = discovery.methodBand;
  if (band.status === "no-response") return <CalmLine title={copy.noResponseModule} />;
  const provenance =
    band.provenance.collectedAtEpochMs != null
      ? localizedAgeFor(locale, band.provenance.collectedAtEpochMs)
      : band.provenance.collectedAt;
  return (
    <div className="rc-method-band">
      <div>
        <h3>{t.homeMethodTitle}</h3>
        <p>{copy.disclosure}</p>
        {provenance ? (
          <p className="rc-method-provenance">
            {copy.methodProvenance}
            {provenance !== "just now" && provenance !== "الآن" ? ` · ${provenance}` : ""}
          </p>
        ) : null}
      </div>
      <ul className="rc-trust-list">
        <CoveragePoint count={band.offers}>
          <span>{`${band.offers} ${copy.methodOffers}`}</span>
        </CoveragePoint>
        <CoveragePoint
          count={band.coupons}
          data-coupon-basis="sitewide"
          data-coupon-count={band.coupons}
        >
          <span>{`${band.coupons} ${copy.methodCoupons}`}</span>
        </CoveragePoint>
        <CoveragePoint count={band.retailersAnswered}>
          <span>{`${band.retailersAnswered}/${band.retailersQueried} ${copy.methodRetailers}`}</span>
        </CoveragePoint>
        <li>
          <svg className="tick" width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="m4 12.5 5 5L20 6.5" />
          </svg>
          <span>{t.trustAffiliate}</span>
        </li>
      </ul>
    </div>
  );
}

function ModuleHead({
  title,
  note,
  action,
}: {
  title: string;
  note?: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="rc-module-head">
      <div>
        <h2>{title}</h2>
        {note ? <span className="rc-live-note">{note}</span> : null}
      </div>
      {action}
    </div>
  );
}

function ModuleBlock({
  title,
  note,
  children,
  action,
}: {
  title: string;
  note?: React.ReactNode;
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <>
      <ModuleHead title={title} note={note} action={action} />
      {children}
    </>
  );
}

function ModuleSection({
  title,
  note,
  children,
  action,
  id,
}: {
  title: string;
  note?: React.ReactNode;
  children: React.ReactNode;
  action?: React.ReactNode;
  id?: string;
}) {
  return (
    <section className="rc-module" id={id}>
      <ModuleHead title={title} note={note} action={action} />
      {children}
    </section>
  );
}

export default async function HomeDiscoveryModules({
  discovery,
  locale,
}: {
  discovery: Promise<HomeDiscovery>;
  locale: Locale;
}) {
  const data = await discovery;
  const copy = HOME_DISCOVERY_COPY[locale];
  const t = getStrings(locale);
  // One baked render clock for every humanised timestamp on this page.
  // eslint-disable-next-line react-hooks/purity -- server component render clock.
  const nowMs = Date.now();
  const liveNote =
    data.collectedAtEpochMs != null ? localizedAgeFor(locale, data.collectedAtEpochMs, nowMs) : null;
  const answered = [...new Set(data.queries.flatMap((q) => q.responders.answered))];
  const noResponse = [...new Set(data.queries.flatMap((q) => q.responders.noResponse))];
  // H-05 — the checked-but-not-shown count is the sixth pulse cell, so the
  // module note carries only the run's live age.
  return (
    <div aria-busy={data.partial ? true : undefined}>
      <p className="rc-home-live">
        <span className="rc-pulse" aria-hidden />
        {`${copy.liveNote}${liveNote ? ` · ${liveNote}` : ""}`}
      </p>
      {data.partial ? (
        <p className="rc-partial rc-home-partial" role="status">
          <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden>
            <circle cx="12" cy="12" r="9" />
            <path d="M12 11v5M12 7.8h.01" />
          </svg>
          <span>
            {t.homePartialNote}
            {answered.length > 0 ? (
              <>
                {" "}
                <bdi className="lat">{answered.slice(0, 4).join(" · ")}</bdi>
                {answered.length > 4 ? " +" + (answered.length - 4) : ""}
              </>
            ) : null}
            {noResponse.length > 0 ? (
              <>
                {" — "}
                <bdi className="lat">{noResponse.slice(0, 4).join(" · ")}</bdi>
                {noResponse.length > 4 ? " +" + (noResponse.length - 4) : ""}
              </>
            ) : null}
          </span>
        </p>
      ) : null}
      <ModuleSection
        title={copy.retailerStripTitle}
        note={
          <>
            <span className="rc-pulse" aria-hidden />
            {liveNote ?? copy.liveLabel}
          </>
        }
      >
        <RetailerStrip module={data.retailerStrip} locale={locale} />
      </ModuleSection>
      {/* H-11 — at 1280 the price drops (left, 1.4fr) and the category index
          (right, 1fr) are one section with a 56px gap; below 1024 they stack. */}
      <section className="rc-module rc-home-split">
        <div className="rc-split-col">
          <ModuleBlock
            title={copy.priceDropsTitle}
            note={
              <>
                <span className="rc-pulse" aria-hidden />
                {t.homeDropsNote}
              </>
            }
            action={
              <LocaleLink href="/price-drops" className="rc-live-note">
                {t.homeAllDrops}
              </LocaleLink>
            }
          >
            <PriceDrops module={data.priceDrops} locale={locale} nowMs={nowMs} />
          </ModuleBlock>
        </div>
        <div className="rc-split-col" id="categories">
          <ModuleBlock title={copy.categoriesTitle}>
            <Categories module={data.categories} locale={locale} />
          </ModuleBlock>
        </div>
      </section>
      <ModuleSection title={copy.methodTitle}>
        <MethodBand discovery={data} locale={locale} />
      </ModuleSection>
    </div>
  );
}

/** The streamed loading state: reserves real module geometry. */
export function HomeDiscoverySkeleton({ locale }: { locale: Locale }) {
  const copy = HOME_DISCOVERY_COPY[locale];
  return (
    <div aria-busy="true">
      <p className="rc-home-live">
        <span className="rc-pulse" aria-hidden />
        {`${copy.liveNote} · …`}
      </p>
      {[copy.retailerStripTitle, copy.priceDropsTitle, copy.categoriesTitle].map((title) => (
        <section className="rc-module" key={title}>
          <div className="rc-module-head">
            <h2>{title}</h2>
          </div>
          <div className="rc-drop-grid">
            {[0, 1, 2].map((i) => (
              <div className="rc-skeleton" key={i}>
                <div className="rc-sk rc-sk-line short" />
                <div className="rc-sk rc-sk-fill rc-sk-media" />
                <div className="rc-sk rc-sk-line" />
                <div className="rc-sk rc-sk-fill rc-sk-price" />
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
