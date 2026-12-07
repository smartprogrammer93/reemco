"use client";

import { EmptyState, ProductCard, Skeleton } from "@/components/ds";
import { fillCopy, shopperCopy } from "@/lib/shopper-copy";
import { savedProductHref } from "@/lib/shopper-list";
import type { Locale } from "@/lib/i18n";
import { useHydrated } from "./useHydrated";
import { useShopperLists } from "./useShopperLists";

/**
 * The wishlist screen. The list lives on this device (plan §5.3 item 6), so
 * the server render paints the design system's skeleton and the browser fills
 * it in after mount — never a false "nothing saved" first paint, and never a
 * layout shift (the skeleton shape matches the card).
 */
export default function WishlistBody({ locale }: { locale: Locale }) {
  const t = shopperCopy(locale);
  const { lists, clear } = useShopperLists();
  const mounted = useHydrated();

  const items = lists.wishlist;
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
          {items.map((item, index) => (
            <li key={item.id} className="min-w-0">
              <ProductCard
                locale={locale}
                productId={item.id}
                href={savedProductHref(locale, item)}
                title={item.title}
                price={item.price}
                was={item.was}
                stores={[]}
                storeCount={item.storeCount}
                imageSrc={item.imageSrc}
                imageAlt={item.title}
                fallbackSrc={item.fallbackSrc ?? "/design/categories/home.svg"}
                priority={index < 4}
                official={item.official}
                deliveryToday={item.deliveryToday}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
