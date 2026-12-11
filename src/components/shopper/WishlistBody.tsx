"use client";

import { useEffect, useState } from "react";
import { EmptyState, ProductCard, Skeleton } from "@/components/ds";
import { formatKwd } from "@/components/ds/format";
import { fillCopy, shopperCopy } from "@/lib/shopper-copy";
import { savedProductHref } from "@/lib/shopper-list";
import { savedPriceChange, type LivePrice } from "@/lib/wishlist-price";
import type { Locale } from "@/lib/i18n";
import { useHydrated } from "./useHydrated";
import { useShopperLists } from "./useShopperLists";

/**
 * The wishlist screen. The list lives on this device (plan §5.3 item 6), so
 * the server render paints the design system's skeleton and the browser fills
 * it in after mount — never a false "nothing saved" first paint, and never a
 * layout shift (the skeleton shape matches the card).
 *
 * A saved price is the price the shopper saw, not today's price. Once the list
 * is on screen the page re-reads the catalog for those ids (`/api/prices`,
 * 48 h freshness) and states the change against the saved number. A failed or
 * stale check keeps the saved price and says so — never a stale number
 * presented as current.
 */
export default function WishlistBody({ locale }: { locale: Locale }) {
  const t = shopperCopy(locale);
  const { lists, clear } = useShopperLists();
  const mounted = useHydrated();

  const items = lists.wishlist;
  const idsKey = items.map((item) => item.id).join(",");
  const [live, setLive] = useState<Record<string, LivePrice>>({});
  // Keyed to the ids it answered for: a changed list is "checking" again
  // without a synchronous setState in the effect.
  const [checkedKey, setCheckedKey] = useState("");
  const checking = checkedKey !== idsKey;

  useEffect(() => {
    if (!mounted || idsKey === "") return;
    const controller = new AbortController();
    fetch(`/api/prices?ids=${encodeURIComponent(idsKey)}`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { prices?: Record<string, LivePrice> } | null) => {
        if (!data?.prices) return;
        const next: Record<string, LivePrice> = {};
        for (const [id, price] of Object.entries(data.prices)) {
          if (price && Number.isFinite(price.total)) next[id] = price;
        }
        setLive(next);
      })
      .catch(() => {
        // Offline or aborted: the saved price stands, and the line says so.
      })
      .finally(() => {
        if (!controller.signal.aborted) setCheckedKey(idsKey);
      });
    return () => controller.abort();
  }, [mounted, idsKey]);

  const lead =
    items.length === 1 ? t.wishlistLeadOne : fillCopy(t.wishlistLead, { n: items.length });

  return (
    <div className="mx-auto w-full max-w-[1200px] px-4 py-6 lg:px-8 lg:py-10">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[26px] font-semibold leading-[1.2] text-ink lg:text-[34px]">
            {t.wishlistTitle}
          </h1>
          {mounted && items.length > 0 && <p className="mt-1 text-[12.5px] text-ink-muted">{lead}</p>}
        </div>
        {mounted && items.length > 0 && (
          <button
            type="button"
            onClick={() => {
              if (window.confirm(t.wishlistClearConfirm)) clear("wishlist");
            }}
            className="inline-flex min-h-11 items-center rounded-md border border-line-strong bg-surface px-4 text-[13px] font-semibold text-ink hover:border-primary hover:text-primary"
          >
            {t.wishlistClear}
          </button>
        )}
      </div>

      {!mounted ? (
        <div className="mt-5">
          <Skeleton locale={locale} count={4} />
        </div>
      ) : items.length === 0 ? (
        <div className="mt-6">
          <EmptyState
            title={t.wishlistEmpty}
            body={t.wishlistEmptyBody}
            actionLabel={t.wishlistBrowse}
            href={locale === "ar" ? "/ar/deals" : "/deals"}
            illustrationSrc="/design/categories/home.svg"
          />
        </div>
      ) : (
        <ul className="mt-5 grid list-none grid-cols-2 gap-3 p-0 lg:grid-cols-4 lg:gap-5" aria-label={t.wishlistTitle}>
          {items.map((item, index) => {
            const price = live[item.id] ?? null;
            const change = savedPriceChange(item.price, price);
            const text = checking
              ? t.wishlistPriceChecking
              : change.kind === "drop"
                ? fillCopy(t.wishlistPriceDrop, { amount: formatKwd(change.amount, locale) })
                : change.kind === "rise"
                  ? fillCopy(t.wishlistPriceRise, { amount: formatKwd(change.amount, locale) })
                  : change.kind === "same"
                    ? t.wishlistPriceSame
                    : t.wishlistPriceUnknown;
            const tone = change.kind === "drop" && !checking ? "text-deal-600" : "text-ink-subtle";
            return (
              <li key={item.id} className="min-w-0">
                <ProductCard
                  locale={locale}
                  productId={item.id}
                  href={savedProductHref(locale, item)}
                  title={item.title}
                  price={price?.total ?? item.price}
                  was={item.was}
                  stores={[]}
                  storeCount={price?.storeCount ?? item.storeCount}
                  imageSrc={item.imageSrc}
                  imageAlt={item.title}
                  fallbackSrc={item.fallbackSrc ?? "/design/categories/home.svg"}
                  priority={index < 4}
                  official={item.official}
                  deliveryToday={item.deliveryToday}
                />
                <p className={`mt-1.5 min-h-[32px] text-[11.5px] font-medium leading-[1.4] ${tone}`}>
                  {text}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
