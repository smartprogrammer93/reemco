import LocaleLink from "@/components/LocaleLink";
import { formatKwdLabel, formatPrice, toKwdNumeric } from "@/lib/format";
import { HOME_MARKET, marketName, offerMarket } from "@/lib/market";
import { proxiedImageSrc } from "@/lib/image-proxy";
import SafeProductImage from "@/components/SafeProductImage";
import StoresLine from "@/components/StoresLine";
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
        </div>
      ))}
      {rest > 0 ? (
        <div className="rc-retailer rc-retailer-more">
          <span className="logo">{t.retailersMoreShort.replace("{n}", String(rest))}</span>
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
              <SafeProductImage src={thumb} alt={imageAlt} title={d.title} width={72} height={72} sizes="72px" />
            </span>
            <div className="rc-drop-main">
              <div className="rc-drop-headline">
                <span className="name" title={d.title}>
                  <bdi>{d.title}</bdi>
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
  return (
    <div className="rc-method-band">
      <div>
        <h3>{t.homeMethodTitle}</h3>
        <p>{copy.disclosure}</p>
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
  // REEA-1773 — the one quiet provenance line: real answering retailers from
  // this load, and its own collection moment. No pulse, no LIVE ticker, no
  // answering/silent lane roll-call.
  const stores = [...new Set(data.queries.flatMap((q) => q.responders.answered))].length;
  return (
    <div aria-busy={data.partial ? true : undefined}>
      <StoresLine
        stores={stores}
        collectedAt={
          data.collectedAtEpochMs != null ? new Date(data.collectedAtEpochMs).toISOString() : undefined
        }
        nowMs={nowMs}
        locale={locale}
        className="rc-home-stores-line"
      />
      <ModuleSection title={copy.retailerStripTitle}>
        <RetailerStrip module={data.retailerStrip} locale={locale} />
      </ModuleSection>
      {/* H-11 — at 1280 the price drops (left, 1.4fr) and the category index
          (right, 1fr) are one section with a 56px gap; below 1024 they stack. */}
      <section className="rc-module rc-home-split">
        <div className="rc-split-col">
          <ModuleBlock
            title={copy.priceDropsTitle}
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
