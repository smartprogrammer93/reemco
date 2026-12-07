import LocaleLink from "@/components/LocaleLink";
import { ProductCard } from "@/components/ds";
import { localeHref } from "@/lib/locale-url";
import type { CategoryView } from "@/lib/category/view";

/**
 * The top-products grid: the exact Results grid — 2 columns at 375 px, 4 at
 * 1440 px, 12/20 px gaps, the same ProductCard anatomy (docs/specs/category.md
 * C-03). Every price is the catalog's minimum total including delivery among
 * fresh in-stock Kuwait offers; a was-price is only a validated drop.
 */
export function CategoryGrid({ view }: { view: CategoryView }) {
  return (
    <ul className="grid list-none grid-cols-2 gap-3 p-0 lg:grid-cols-4 lg:gap-5">
      {view.cards.map((card, index) => (
        <li key={card.id} className="min-w-0">
          <ProductCard
            locale={view.locale}
            productId={card.id}
            href={localeHref(view.locale, card.href)}
            brand={card.brand}
            variant={[card.storage, card.color].filter(Boolean).join(" · ") || undefined}
            title={card.title}
            price={card.price}
            was={card.was}
            stores={card.stores}
            storeCount={card.storeCount}
            imageSrc={card.imageSrc}
            imageAlt={card.imageAlt}
            fallbackSrc={card.fallbackSrc}
            priority={index < 4}
            official={card.official}
            deliveryToday={card.deliveryToday}
          />
        </li>
      ))}
    </ul>
  );
}

/** Results-style "Show more" for a category with more rows than the first
 *  page; the link is addressable and server-rendered. */
export function CategoryShowMore({ view, href }: { view: CategoryView; href: string }) {
  return (
    <div className="flex justify-center">
      <LocaleLink
        href={localeHref(view.locale, href)}
        className="inline-flex min-h-11 items-center justify-center rounded-md border border-line-strong bg-surface px-5 text-[13px] font-semibold text-ink hover:border-primary hover:text-primary"
      >
        {view.locale === "ar" ? "عرض المزيد من المنتجات" : "Show more products"}
      </LocaleLink>
    </div>
  );
}
