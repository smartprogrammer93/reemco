import LocaleLink from "@/components/LocaleLink";
import { DealCard } from "@/components/ds/DealCard";
import { ProductCard } from "@/components/ds/ProductCard";
import { SwipeRow, SwipeRowItem } from "@/components/ds/SwipeRow";
import {
  departmentCopy,
  departmentHref,
  departmentLabel,
  departmentText,
} from "@/lib/department-copy";
import { getHomeDepartmentSections } from "@/lib/departments/home";
import { productCountPhrase, storeCountPhrase } from "@/lib/count-nouns";
import { homeCopy } from "@/lib/home/copy";
import { localeHref } from "@/lib/locale-url";
import type { Locale } from "@/lib/i18n";

/**
 * Home: the validated Deals row and one balanced product grid per qualifying
 * department (departments plan D2/D3).
 *
 * A department row is four to six equal ProductCards, never one oversized deal
 * card beside two small ones. A department with fewer than four photographed,
 * fresh products is hidden rather than padded; every department that qualifies
 * is present, and Deals is its own row. All cards carry the clean display
 * title and the real store names.
 */
export async function DepartmentSections({ locale }: { locale: Locale }) {
  const copy = departmentCopy(locale);
  const home = homeCopy(locale);
  const { deals, departments } = await getHomeDepartmentSections(locale);
  if (deals.length === 0 && departments.length === 0) return null;

  return (
    <div className="mt-8 flex flex-col gap-10 md:mt-12 md:gap-12">
      {deals.length > 0 ? (
        <section aria-labelledby="home-deals-title">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2
                id="home-deals-title"
                className="text-[20px] font-semibold leading-[1.25] text-ink md:text-[24px]"
              >
                {home.dropsTitle}
              </h2>
              <p className="mt-1 text-[13px] leading-[1.45] text-ink-subtle">{home.dropsSub}</p>
            </div>
            <LocaleLink
              href="/price-drops"
              className="inline-flex min-h-11 items-center text-[13px] font-semibold text-brand-700 hover:underline dark:text-brand-300"
            >
              {copy.viewAllDeals}
            </LocaleLink>
          </div>
          <SwipeRow label={home.dropsTitle}>
            {deals.map((deal) => (
              <SwipeRowItem key={deal.productId}>
                <DealCard
                  locale={locale}
                  href={localeHref(locale, deal.href)}
                  title={deal.title}
                  now={deal.now}
                  was={deal.was}
                  dropLabel={deal.dropLabel}
                  store={{
                    name: deal.storeName,
                    nameAr: deal.storeNameAr,
                    markSrc: deal.storeMarkSrc,
                    tileSrc: deal.storeTileSrc,
                  }}
                  imageSrc={deal.imageSrc}
                  imageAlt={deal.imageAlt}
                  fallbackSrc={deal.fallbackSrc}
                />
              </SwipeRowItem>
            ))}
          </SwipeRow>
        </section>
      ) : null}

      {departments.map((section) => {
        const name = departmentLabel(section.slug, locale);
        return (
          <section key={section.slug} aria-labelledby={`home-dept-${section.slug}-title`}>
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <h2
                  id={`home-dept-${section.slug}-title`}
                  className="text-[20px] font-semibold leading-[1.25] text-ink md:text-[24px]"
                >
                  <bdi>{name}</bdi>
                </h2>
                <p className="mt-1 text-[13px] leading-[1.45] text-ink-subtle">
                  <bdi>
                    {storeCountPhrase(section.storeCount, locale)}
                    {" · "}
                    {productCountPhrase(section.productCount, locale)}
                  </bdi>
                </p>
              </div>
              <LocaleLink
                href={departmentHref(section.slug)}
                className="inline-flex min-h-11 items-center text-[13px] font-semibold text-brand-700 hover:underline dark:text-brand-300"
              >
                {departmentText(copy.seeDepartment, { name })}
              </LocaleLink>
            </div>
            <SwipeRow label={name}>
              {section.products.map((product) => (
                <SwipeRowItem key={product.productId}>
                  <ProductCard
                    locale={locale}
                    productId={product.productId}
                    href={localeHref(locale, product.href)}
                    title={product.title}
                    price={product.price}
                    stores={product.stores}
                    storeCount={product.storeCount}
                    imageSrc={product.imageSrc}
                    imageAlt={product.imageAlt}
                    fallbackSrc={product.fallbackSrc}
                  />
                </SwipeRowItem>
              ))}
            </SwipeRow>
          </section>
        );
      })}
    </div>
  );
}
