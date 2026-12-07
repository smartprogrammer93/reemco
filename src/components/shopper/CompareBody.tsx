"use client";

import { useState } from "react";
import { EmptyState, PriceTag } from "@/components/ds";
import { fillCopy, shopperCopy } from "@/lib/shopper-copy";
import { MAX_COMPARE, savedProductHref } from "@/lib/shopper-list";
import type { Locale } from "@/lib/i18n";
import { useHydrated } from "./useHydrated";
import { useShopperLists } from "./useShopperLists";

/**
 * The compare table (plan §5.3 item 6: "Compare (up to 4 products side by
 * side)"). Four columns on desktop; on a phone the table scrolls inside its own
 * container so the page itself never gains a horizontal scrollbar.
 *
 * It is a real `<table>`: the product is a `<th scope="col">`, every attribute
 * label is a `<th scope="row">`, so a screen reader announces "Lowest price,
 * <product>" instead of a wall of cells.
 *
 * Only what the shopper saved is shown, and only shelf facts we can stand
 * behind: the price is the minimum in-stock Kuwait total the shelf printed, and
 * warranty/delivery are stated as "check on the product page" when the shelf
 * did not carry them — never guessed.
 */
function CompareThumb({ src, fallbackSrc, title }: { src?: string; fallbackSrc?: string; title: string }) {
  const safe = fallbackSrc ?? "/design/categories/home.svg";
  const [current, setCurrent] = useState(src ?? safe);
  return (
    <img
      src={current}
      alt={title}
      loading="lazy"
      onError={() => setCurrent(safe)}
      className="h-full w-full object-contain p-[11%]"
    />
  );
}

export default function CompareBody({ locale }: { locale: Locale }) {
  const t = shopperCopy(locale);
  const { lists, remove, clear } = useShopperLists();
  const mounted = useHydrated();

  const items = lists.compare;
  // A row is only drawn when at least one saved product actually carries the
  // fact: an all-dash row tells the shopper nothing.
  const hasBrand = items.some((item) => item.brand);
  const hasVariant = items.some((item) => item.variant || item.storage || item.color);

  return (
    <div className="mx-auto w-full max-w-[1200px] px-4 py-6 lg:px-8 lg:py-10">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[26px] font-semibold leading-[1.2] text-ink lg:text-[34px]">
            {t.compareTitle}
          </h1>
          <p className="mt-1 text-[12.5px] text-ink-muted">{fillCopy(t.compareLead, { n: MAX_COMPARE })}</p>
        </div>
        {mounted && items.length > 0 && (
          <button
            type="button"
            onClick={() => clear("compare")}
            className="inline-flex min-h-11 items-center rounded-md border border-line-strong bg-surface px-4 text-[13px] font-semibold text-ink hover:border-primary hover:text-primary"
          >
            {t.compareClear}
          </button>
        )}
      </div>

      {!mounted ? (
        <div className="mt-5 flex gap-3" aria-busy="true">
          {Array.from({ length: 2 }, (_, index) => (
            <div key={index} className="h-[320px] flex-1 animate-shimmer rounded-lg border border-line bg-surface-sunken" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="mt-6">
          <EmptyState
            title={t.compareEmpty}
            body={t.compareEmptyBody}
            actionLabel={t.compareBrowse}
            href={locale === "ar" ? "/ar/deals" : "/deals"}
            illustrationSrc="/design/categories/home.svg"
          />
        </div>
      ) : (
        <>
          {items.length >= MAX_COMPARE && (
            <p className="mt-4 rounded-md border border-line bg-surface-sunken px-3 py-2 text-[12.5px] text-ink-muted">
              {fillCopy(t.compareFullNotice, { n: MAX_COMPARE })}
            </p>
          )}
          <div className="mt-5 overflow-x-auto">
            <table className="w-full min-w-[560px] border-collapse text-start">
              <caption className="sr-only">{t.compareTitle}</caption>
              <thead>
                <tr>
                  <th scope="col" className="w-[92px] border-b border-line p-2">
                    <span className="sr-only">{t.compareRowCategory}</span>
                  </th>
                  {items.map((item) => (
                    <th
                      key={item.id}
                      scope="col"
                      className="min-w-[140px] border-b border-line p-2 align-bottom text-start font-normal"
                    >
                      <a href={savedProductHref(locale, item)} className="flex flex-col gap-2">
                        <span className="flex aspect-square w-full max-w-[112px] items-center justify-center overflow-hidden rounded-md bg-white">
                          <CompareThumb src={item.imageSrc} fallbackSrc={item.fallbackSrc} title={item.title} />
                        </span>
                        <span dir="auto" className="line-clamp-2 text-[13px] font-semibold leading-[1.3] text-ink">
                          {item.title}
                        </span>
                      </a>
                      <button
                        type="button"
                        onClick={() => remove("compare", item.id)}
                        className="mt-1 min-h-11 px-1 text-[12px] font-semibold text-primary underline-offset-4 hover:underline"
                      >
                        {t.compareRemove}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row" className="border-b border-line p-2 text-start text-[12px] font-medium text-ink-muted">
                    {t.compareRowPrice}
                  </th>
                  {items.map((item) => (
                    <td key={item.id} className="border-b border-line p-2 align-top">
                      {item.price > 0 ? (
                        <PriceTag amount={item.price} was={item.was} locale={locale} size="card" />
                      ) : (
                        <span className="text-[13px] text-ink-subtle">{t.wishlistNoPrice}</span>
                      )}
                    </td>
                  ))}
                </tr>
                <tr>
                  <th scope="row" className="border-b border-line p-2 text-start text-[12px] font-medium text-ink-muted">
                    {t.compareRowStores}
                  </th>
                  {items.map((item) => (
                    <td key={item.id} className="border-b border-line p-2 text-[13px] text-ink">
                      {item.storeCount > 0 ? item.storeCount : "—"}
                    </td>
                  ))}
                </tr>
                <tr>
                  <th scope="row" className="border-b border-line p-2 text-start text-[12px] font-medium text-ink-muted">
                    {t.compareRowWarranty}
                  </th>
                  {items.map((item) => (
                    <td key={item.id} className="border-b border-line p-2 text-[13px] text-ink">
                      {item.official ? t.compareWarrantyOfficial : t.compareWarrantyUnknown}
                    </td>
                  ))}
                </tr>
                <tr>
                  <th scope="row" className="border-b border-line p-2 text-start text-[12px] font-medium text-ink-muted">
                    {t.compareRowDelivery}
                  </th>
                  {items.map((item) => (
                    <td key={item.id} className="border-b border-line p-2 text-[13px] text-ink">
                      {item.deliveryToday ? t.compareDeliveryToday : t.compareDeliveryStandard}
                    </td>
                  ))}
                </tr>
                {hasBrand && (
                <tr>
                  <th scope="row" className="border-b border-line p-2 text-start text-[12px] font-medium text-ink-muted">
                    {t.compareRowBrand}
                  </th>
                  {items.map((item) => (
                    <td key={item.id} className="border-b border-line p-2 text-[13px] text-ink">
                      {item.brand ?? "—"}
                    </td>
                  ))}
                </tr>
                )}
                {hasVariant && (
                <tr>
                  <th scope="row" className="border-b border-line p-2 text-start text-[12px] font-medium text-ink-muted">
                    {t.compareRowVariant}
                  </th>
                  {items.map((item) => (
                    <td key={item.id} className="border-b border-line p-2 text-[13px] text-ink">
                      {item.variant ?? ([item.storage, item.color].filter(Boolean).join(" · ") || "—")}
                    </td>
                  ))}
                </tr>
                )}
                <tr>
                  <th scope="row" className="p-2" />
                  {items.map((item) => (
                    <td key={item.id} className="p-2 align-top">
                      <a
                        href={savedProductHref(locale, item)}
                        className="inline-flex min-h-11 items-center justify-center rounded-md bg-primary px-4 text-[13px] font-semibold text-on-primary hover:bg-primary-hover"
                      >
                        {t.compareView}
                      </a>
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
