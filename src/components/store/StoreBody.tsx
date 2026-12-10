import { ProductCard } from "@/components/ds";
import { categoryCopy } from "@/lib/category/copy";
import { categoryBatchEndpoint, categoryViewHref } from "@/lib/category/view";
import { CategoryControls, CategoryFacetRail } from "@/components/category/CategoryControls";
import { CategoryGrid } from "@/components/category/CategoryGrid";
import { EmptyState } from "@/components/ds";
import { localeHref } from "@/lib/locale-url";
import type { StoreView } from "@/lib/store/view";

/**
 * The store page body: the store's own header facts (name, logo, the
 * departments it earns a place in under the 50+ / 5% rule, delivery, payment
 * methods, warranty), the cheapest products it sells, then its catalogue with
 * the same sort/filter controls as a category page.
 *
 * Every number here is the catalog's: the departments come from the same
 * materialised rule the department pages read, and the grid counts the rows it
 * can show.
 */
export function StoreBody({ view, logo }: { view: StoreView; logo?: string }) {
  const copy = categoryCopy(view.locale);
  const profile = view.storeProfile;
  const departmentsHref = (dept: string) =>
    localeHref(
      view.locale,
      categoryViewHref({ locale: view.locale, slug: view.slug, basePath: "/store", dept }),
    );
  return (
    <>
      <header className="mt-3 flex flex-col gap-3">
        <div className="flex items-center gap-3">
          {logo ? (
            <img src={logo} alt="" className="h-12 w-12 rounded-md object-contain" />
          ) : (
            <span className="flex h-12 w-12 items-center justify-center rounded-md bg-canvas text-[18px] font-semibold text-ink">
              {view.storeProfile.name.slice(0, 1)}
            </span>
          )}
          <div className="min-w-0">
            <h1 className="text-[26px] font-semibold leading-[1.2] text-ink md:text-[32px]">
              {view.name}
            </h1>
            <p className="text-[12.5px] text-ink-subtle">{view.countLine}</p>
          </div>
        </div>
        <ul className="flex list-none flex-wrap gap-2 p-0 text-[12.5px] text-ink-subtle">
          <li className="rounded-full border border-line bg-surface px-3 py-1">{profile.deliveryLine}</li>
          {profile.paymentsLine ? (
            <li className="rounded-full border border-line bg-surface px-3 py-1">{profile.paymentsLine}</li>
          ) : null}
          {profile.official ? (
            <li className="rounded-full border border-line bg-surface px-3 py-1">
              {view.locale === "ar" ? "ضمان الوكيل الرسمي" : "Official-agent warranty"}
            </li>
          ) : null}
        </ul>
        <p className="text-[13px] leading-[1.5] text-ink-subtle">{view.heroSentence}</p>
      </header>

      {profile.departments.length > 0 ? (
        <section className="mt-6" aria-labelledby="store-departments">
          <h2 id="store-departments" className="text-[16px] font-semibold text-ink">
            {profile.departmentsTitle}
          </h2>
          <ul className="mt-2 flex list-none flex-wrap gap-2 p-0">
            {profile.departments.map((department) => (
              <li key={department.slug}>
                <a
                  href={departmentsHref(department.slug)}
                  className="inline-flex items-center gap-2 rounded-full border border-line bg-surface px-3 py-1.5 text-[13px] text-ink hover:border-brand-600"
                >
                  <span>{department.label}</span>
                  <span className="numeric text-ink-subtle">{department.productCount}</span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <p className="mt-4 text-[12.5px] text-ink-subtle">{profile.noDepartments}</p>
      )}

      {view.cheapest.length > 0 ? (
        <section className="mt-6" aria-labelledby="store-cheapest">
          <h2 id="store-cheapest" className="text-[16px] font-semibold text-ink">
            {profile.cheapestTitle}
          </h2>
          <ul className="mt-2 grid list-none grid-cols-2 gap-3 p-0 lg:grid-cols-4 lg:gap-5">
            {view.cheapest.map((card) => (
              <li key={card.id} className="min-w-0">
                <ProductCard
                  locale={view.locale}
                  productId={card.id}
                  href={localeHref(view.locale, card.href)}
                  brand={card.brand}
                  title={card.title}
                  price={card.price}
                  was={card.was}
                  stores={card.stores}
                  storeCount={card.storeCount}
                  imageSrc={card.imageSrc}
                  imageAlt={card.imageAlt}
                  fallbackSrc={card.fallbackSrc}
                  official={card.official}
                  deliveryToday={card.deliveryToday}
                />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="mt-6" aria-labelledby="store-products">
        {view.empty ? (
          <EmptyState
            title={copy.emptyTitle.replace("{category}", view.storeProfile.name)}
            body={copy.emptyBody}
            actionLabel={copy.emptyAction}
            href={localeHref(view.locale, "/results")}
            illustrationSrc={view.artSrc}
          />
        ) : (
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:gap-6">
            <div className="hidden lg:sticky lg:top-[88px] lg:block lg:w-[230px] lg:shrink-0">
              <CategoryFacetRail view={view} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="mb-3">
                <CategoryControls view={view} />
              </div>
              <h2 id="store-products" className="mb-2 text-[18px] font-semibold leading-[1.25] text-ink md:text-[20px]">
                {view.storeProfile.name}
              </h2>
              <CategoryGrid
                locale={view.locale}
                initialCards={view.cards}
                initialPage={view.loadedThrough}
                total={view.total}
                hasMore={view.hasMore}
                endpoint={categoryBatchEndpoint(view)}
                baseHref={categoryViewHref({
                  dept: view.scopeDept ?? undefined,
                  locale: view.locale,
                  slug: view.slug,
                  basePath: "/store",
                  sort: view.sort,
                  filters: view.activeFilters,
                })}
              />
            </div>
          </div>
        )}
      </section>
    </>
  );
}
