"use client";

import { useState } from "react";
import { PriceTag } from "./PriceTag";
import { SaveButton } from "./SaveButton";
import { formatKwd, discountPercent, storeCountLabel, unitPriceLabel, variantCountLabel, type Locale } from "./format";
import type { SavedProduct } from "@/lib/shopper-list";

export type CardStore = { name: string; markSrc?: string };

const copy = {
  en: {
    from: "from",
    outOfStock: "Out of stock",
    official: "Official agent",
    deliveryToday: "Delivery today",
    accessory: "Accessory",
    preOwned: "Pre-owned",
    refurbished: "Refurbished",
    bundle: "Bundle",
  },
  ar: {
    from: "ابتداءً من",
    outOfStock: "غير متوفر",
    official: "وكيل رسمي",
    deliveryToday: "توصيل اليوم",
    accessory: "إكسسوار",
    preOwned: "مستعمل",
    refurbished: "مجدد",
    bundle: "حزمة",
  },
} as const;

/**
 * ProductCard — results grid, category grid, similar-products rail.
 * One link with an accessible name. The image plate reserves 1:1 space and
 * always falls back to category art, so a missing photo never renders an empty
 * box and never shifts layout. The well is white because the retailer photos
 * are shot on white; a cream well paints them as white patches.
 *
 * The save control (design system §1) sits at the plate's top-inline-end as a
 * separate 44 px button with a 32 px pill, so the card keeps one link with one
 * accessible name and the heart still has `aria-pressed` state of its own. It
 * only renders when the caller knows the catalog identity (`productId`).
 */
export function ProductCard({
  locale,
  productId,
  href,
  title,
  price,
  was,
  stores,
  storeCount,
  brand,
  variant,
  imageSrc,
  imageAlt,
  fallbackSrc,
  variantCount,
  variantLabel,
  variantChip,
  priority = false,
  outOfStock = false,
  official = false,
  deliveryToday = false,
  accessory = false,
  condition,
  unitPrice,
}: {
  locale: Locale;
  /** Catalog identity; enables the wishlist control and names the saved row. */
  productId?: string;
  href: string;
  title: string;
  price: number;
  /** Only a drop validated against our own price history; never a retailer
   *  compare-at price (design system §1). */
  was?: number;
  stores: CardStore[];
  /** A saved row carries the store count without the mark tiles. */
  storeCount?: number;
  /** Catalog brand, kept on the saved record so the compare table can name it. */
  brand?: string;
  /** Variant summary ("256GB · Black"), kept for the compare table. */
  variant?: string;
  imageSrc?: string;
  imageAlt: string;
  fallbackSrc: string;
  variantCount?: number;
  variantLabel?: string;
  /** The colour/device variant this card is, when its cleaned title would
   *  otherwise match a sibling card in the same grid. Rendered as a chip on
   *  the image plate so it stays visible under the two-line title clamp. */
  variantChip?: string;
  /** Above-the-fold grid cards load eagerly so the first paint is not held
   *  behind lazy image scheduling. */
  priority?: boolean;
  outOfStock?: boolean;
  official?: boolean;
  deliveryToday?: boolean;
  /** An accessory of the queried device, not the device itself: the card says
   *  so, and the catalog ranks it below the device shelf. */
  accessory?: boolean;
  /** A used, refurbished or bundle listing: labelled on the card and ranked
   *  after new single items for the same query. */
  condition?: "pre-owned" | "refurbished" | "bundle";
  /** KD per kg / litre / 100 ml / 100 pieces for a consumable listing whose
   *  pack is proven; absent everywhere else, so no card guesses a basis. */
  unitPrice?: { basis: "kg" | "L" | "100ml" | "100pcs"; value: number };
}) {
  const t = copy[locale];
  const [photoFailed, setPhotoFailed] = useState(false);
  // The illustration under the photo is a placeholder, not a backdrop: once a
  // real photo has decoded it must not show through a transparent PNG.
  const [photoLoaded, setPhotoLoaded] = useState(false);
  const pct = was !== undefined ? discountPercent(price, was) : null;
  const storeTotal = storeCount ?? stores.length;
  const storesLabel = storeCountLabel(storeTotal, locale);
  // Store names, not two-letter monograms: a card must name the Kuwaiti stores
  // AT the price it shows. The data layer hands the cheapest stores first, so
  // the first name is the store the "from" price belongs to; the rest of the
  // row's stores are counted. REEA-1890 — the count comes from the product's
  // store count, so one named store still says "+8".
  const storeNames = [...new Set(stores.map((store) => store.name.trim()).filter(Boolean))];
  const namedStores = storeNames.slice(0, 2);
  const otherStores = Math.max(0, (storeCount ?? storeNames.length) - namedStores.length);
  const storeNamesLabel =
    namedStores.length > 0
      ? `${namedStores.join(" · ")}${otherStores > 0 ? ` +${otherStores}` : ""}`
      : storesLabel;
  const label = [
    title,
    `${t.from} ${formatKwd(price, locale)}`,
    unitPrice ? unitPriceLabel(unitPrice, locale) : null,
    storeTotal > 0 ? storesLabel : null,
    pct !== null ? (locale === "ar" ? `خصم ${pct}٪` : `${pct} % off`) : null,
    // The card link's aria-label overrides its content, so every badge the
    // shopper can see is also spoken here (REEA-1917 item 4).
    condition === "pre-owned" ? t.preOwned : condition === "refurbished" ? t.refurbished : condition === "bundle" ? t.bundle : null,
    accessory ? t.accessory : null,
    outOfStock ? t.outOfStock : null,
    official ? t.official : null,
    deliveryToday ? t.deliveryToday : null,
  ]
    .filter(Boolean)
    .join(", ");

  // Locale-independent and query-free: a saved row is addressable from either
  // language and never carries a stale search term.
  const bareHref = (href.startsWith("/ar/") ? href.slice(3) : href).split("?")[0];
  const savedItem: SavedProduct | undefined = productId
    ? {
        id: productId,
        title,
        href: bareHref.startsWith("/") ? bareHref : `/product/${productId}`,
        price,
        storeCount: storeCount ?? stores.length,
        ...(brand?.trim() ? { brand: brand.trim() } : {}),
        ...(variant?.trim() ? { variant: variant.trim() } : {}),
        ...(was !== undefined && was > price ? { was } : {}),
        ...(imageSrc ? { imageSrc } : {}),
        ...(fallbackSrc ? { fallbackSrc } : {}),
        ...(official ? { official: true } : {}),
        ...(deliveryToday ? { deliveryToday: true } : {}),
      }
    : undefined;

  return (
    <article className="relative flex h-full flex-col overflow-hidden rounded-lg border border-line bg-surface shadow-e1 transition-[border-color,box-shadow] duration-[120ms] hover:border-line-strong hover:shadow-e2">
      {savedItem && (
        <div className="absolute end-0 top-0 z-10">
          <SaveButton locale={locale} item={savedItem} />
        </div>
      )}
      <a href={href} aria-label={label} className="flex min-h-0 flex-1 flex-col">
        <div className="relative aspect-square w-full overflow-hidden bg-white">
          {/* The category illustration paints from the server-rendered HTML
              under the photo. A photo that 404s (or is still in flight) never
              leaves an empty box, and the first card's paint is not deferred
              to hydration (the category/results LCP gate is 2 s). */}
          <img
            src={fallbackSrc}
            alt=""
            aria-hidden
            loading={priority ? "eager" : "lazy"}
            className={`absolute inset-0 h-full w-full object-contain p-[11%] transition-opacity duration-150 ${photoLoaded ? "opacity-0" : ""}`}
          />
          {imageSrc ? (
            <img
              ref={(el) => {
                // A photo that 404s during the initial HTML parse fails before
                // React hydrates, so onError never runs. Hide it and let the
                // illustration underneath show.
                if (el && el.complete && el.naturalWidth === 0 && !photoFailed) {
                  setPhotoFailed(true);
                }
                if (el && el.complete && el.naturalWidth > 0 && !photoLoaded) {
                  setPhotoLoaded(true);
                }
              }}
              src={imageSrc}
              alt={imageAlt}
              loading={priority ? "eager" : "lazy"}
              fetchPriority={priority ? "high" : "auto"}
              onError={() => setPhotoFailed(true)}
              onLoad={() => setPhotoLoaded(true)}
              className={`absolute inset-0 h-full w-full object-contain p-[11%] ${
                outOfStock ? "opacity-60" : ""
              } ${photoFailed ? "opacity-0" : ""}`}
            />
          ) : null}
          {pct !== null && (
            <span dir="ltr" className="absolute start-2 top-2 rounded-xs bg-accent-500 px-[7px] py-1 text-[11px] font-bold text-on-accent">
              −{pct}
              {"\u2009%"}
            </span>
          )}
          {(variantChip || (variantCount !== undefined && variantCount > 1)) && (
            <span className="absolute bottom-2 start-2 flex max-w-[calc(100%-16px)] flex-col items-start gap-1">
              {variantChip ? (
                <span
                  dir="auto"
                  className="rounded-sm bg-surface/90 px-1.5 py-0.5 text-[10px] font-semibold leading-tight text-ink-muted"
                >
                  <bdi>{variantChip}</bdi>
                </span>
              ) : null}
              {variantCount !== undefined && variantCount > 1 && (
                <span className="rounded-sm bg-surface/90 px-1.5 py-0.5 text-[10px] font-semibold text-ink-muted">
                  {variantLabel ?? variantCountLabel(variantCount, locale)}
                </span>
              )}
            </span>
          )}
        </div>
        <div className="flex flex-1 flex-col gap-1 px-2.5 pb-3">
          {/* dir="auto" keeps a Latin product name left-to-right inside the
              Arabic page, so a 2-line clamp ends its ellipsis on the right. */}
          <p
            dir="auto"
            data-card-title
            className="line-clamp-2 min-h-[36px] text-[13.5px] font-semibold leading-[1.32] text-ink rtl:text-right"
          >
            {title}
          </p>
          <span className="text-[11px] font-medium text-ink-subtle">{t.from}</span>
          <PriceTag amount={price} locale={locale} size="card" />
          {unitPrice ? (
            <span className="text-[11px] font-medium text-ink-subtle">
              <bdi>{unitPriceLabel(unitPrice, locale)}</bdi>
            </span>
          ) : null}
          <span
            dir="auto"
            className="line-clamp-1 text-[11.5px] text-ink-muted"
            title={storeNames.length > 0 ? storeNames.join(", ") : undefined}
          >
            <bdi>{storeNamesLabel}</bdi>
          </span>
          <div className="mt-auto flex flex-col gap-1.5 pt-1">
            <span className="inline-flex flex-wrap gap-1">
              {accessory && (
                <span className="rounded-xs bg-sand-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-ink-muted dark:bg-surface-sunken">
                  {t.accessory}
                </span>
              )}
              {condition && (
                <span className="rounded-xs bg-sand-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-ink-muted dark:bg-surface-sunken">
                  {condition === "pre-owned"
                    ? t.preOwned
                    : condition === "refurbished"
                      ? t.refurbished
                      : t.bundle}
                </span>
              )}
              {outOfStock ? (
                <span className="rounded-xs bg-sand-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-ink-muted dark:bg-surface-sunken">
                  {t.outOfStock}
                </span>
              ) : (
                <>
                  {official && (
                    <span className="rounded-xs bg-brand-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-brand-700 dark:bg-brand-950 dark:text-brand-200">
                      {t.official}
                    </span>
                  )}
                  {deliveryToday && (
                    <span className="rounded-xs bg-sand-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-ink-muted dark:bg-surface-sunken">
                      {t.deliveryToday}
                    </span>
                  )}
                </>
              )}
            </span>
          </div>
        </div>
      </a>
    </article>
  );
}
