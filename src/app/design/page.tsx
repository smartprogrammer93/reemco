import type { Metadata } from "next";
import type { ReactNode } from "react";
import {
  AlertButton,
  CategoryTile,
  DealCard,
  EmptyState,
  FilterSheet,
  OfferRow,
  PriceHistoryChart,
  PriceTag,
  ProductCard,
  Skeleton,
  StoreBadge,
  VariantPicker,
  type Locale,
} from "@/components/ds";
import "../globals.css";

/**
 * /design — the design-system v1 preview (REEA-1790).
 * Noindex. Renders every component from docs/design/components.md in EN and
 * AR so the built library can be compared against the committed spec sheets.
 * Preview data mirrors the spec's sample values; it is not offer data.
 */

export const metadata: Metadata = {
  title: "Design system v1 — Reemco",
  description: "The Reemco shopper component library, EN and AR, light and dark.",
  robots: { index: false, follow: false },
};

type DesignPageProps = {
  searchParams: Promise<{ theme?: string }>;
};

const copy = {
  en: {
    kicker: "Design system v1",
    title: "Component library",
    lead: "Every component in the spec, at production values. Kuwait only, KWD with three decimals. Toggle the theme; the Arabic block is the same component with dir=rtl.",
    light: "Light",
    dark: "Dark",
    names: {
      productCard: "ProductCard",
      priceTag: "PriceTag",
      storeBadge: "StoreBadge",
      offerRow: "OfferRow",
      variantPicker: "VariantPicker",
      filterSheet: "FilterSheet",
      priceHistory: "PriceHistoryChart",
      alertButton: "AlertButton",
      categoryTile: "CategoryTile",
      dealCard: "DealCard",
      emptyState: "EmptyState",
      skeleton: "Skeleton",
    },
    productTitle: "Black+Decker AF3500 4L air fryer",
    dealTitle: "iPhone 17 Pro 256GB",
    from: "from",
    stores: ["Xcite", "eureka", "Best", "Blink", "Jarir", "Sultan Center", "Lulu", "noon", "Alpha Store"],
    dropLabel: "Drop seen 3 h ago",
    variantStorage: "Storage",
    variantColour: "Colour",
    choose: "Choose",
    outOfStockKuwait: "Out of stock in Kuwait",
    facets: [
      { id: "category", label: "Category", options: [{ value: "air-fryers", label: "Air fryers", count: 42 }] },
      { id: "brand", label: "Brand", options: [{ value: "philips", label: "Philips", count: 18 }, { value: "ninja", label: "Ninja", count: 9 }] },
      { id: "price", label: "Price", options: [{ value: "under-100", label: "Under KD 100", count: 61 }] },
      { id: "store", label: "Store", options: [{ value: "xcite", label: "Xcite", count: 24 }, { value: "eureka", label: "eureka", count: 12 }] },
      { id: "warranty", label: "Official warranty only", options: [{ value: "official", label: "Official agent", count: 33, checked: true }] },
      { id: "delivery", label: "Delivery today", options: [{ value: "today", label: "Delivered today", count: 19 }] },
    ],
    chartGuidance: {
      title: "Good time to buy",
      body: "8 % below the 90-day average. The price fell 3 times in the last 30 days.",
    },
    empty: {
      title: "No offers in Kuwait right now",
      body: "We could not find this product in stock at a Kuwait store. Try a similar model.",
      action: "Browse similar products",
    },
    categories: [
      { label: "Phones", count: 1240, art: "/design/categories/phones.svg" },
      { label: "Laptops", count: 860, art: "/design/categories/laptops.svg" },
      { label: "TVs", count: 410, art: "/design/categories/tv.svg" },
    ],
    offers: [
      { store: "Xcite", mark: "store-xcite", total: 431.4, price: 429.9, delivery: 1.5, eta: "tomorrow", warranty: "official" as const, payments: ["KNET", "Apple Pay", "Tabby"], stock: "in" as const, best: true },
      { store: "eureka", mark: "store-eureka", total: 434.9, price: 434.9, delivery: 0, eta: "2 days", warranty: "official" as const, payments: ["KNET", "Tabby"], stock: "in" as const },
      { store: "Best", mark: "store-best", total: 441.9, price: 439.9, delivery: 2, eta: "tomorrow", warranty: "international" as const, payments: ["KNET", "COD"], stock: "low" as const },
      { store: "Blink", mark: "store-blink", total: 432.9, price: 429.9, delivery: 3, eta: "3 days", warranty: "grey" as const, payments: ["KNET", "Apple Pay"], stock: "in" as const },
    ],
  },
  ar: {
    kicker: "نظام التصميم v1",
    title: "مكتبة المكوّنات",
    lead: "كل مكوّن في المواصفات بالقيم الإنتاجية. الكويت فقط، وبالدينار الكويتي بثلاث خانات عشرية. المقطع العربي هو المكوّن نفسه مع dir=rtl.",
    light: "فاتح",
    dark: "داكن",
    names: {
      productCard: "بطاقة المنتج",
      priceTag: "بطاقة السعر",
      storeBadge: "شارة المتجر",
      offerRow: "صف العرض",
      variantPicker: "اختيار المتغير",
      filterSheet: "ورقة الفلاتر",
      priceHistory: "سجل الأسعار",
      alertButton: "زر التنبيه",
      categoryTile: "بطاقة الفئة",
      dealCard: "بطاقة العرض",
      emptyState: "حالة فارغة",
      skeleton: "هيكل التحميل",
    },
    productTitle: "قلاية هوائية Black+Decker AF3500 سعة 4 لتر",
    dealTitle: "آيفون 17 برو 256 غيغابايت",
    from: "ابتداءً من",
    stores: ["إكسايت", "يوريكا", "بست", "بلينك", "جرير", "سنتر سلطان", "لولو", "نون", "ألفا ستور"],
    dropLabel: "انخفض السعر قبل 3 ساعات",
    variantStorage: "السعة",
    variantColour: "اللون",
    choose: "اختر",
    outOfStockKuwait: "غير متوفر في الكويت",
    facets: [
      { id: "category", label: "الفئة", options: [{ value: "air-fryers", label: "قلايات هوائية", count: 42 }] },
      { id: "brand", label: "العلامة التجارية", options: [{ value: "philips", label: "فيليبس", count: 18 }, { value: "ninja", label: "نينجا", count: 9 }] },
      { id: "price", label: "السعر", options: [{ value: "under-100", label: "أقل من 100 د.ك", count: 61 }] },
      { id: "store", label: "المتجر", options: [{ value: "xcite", label: "إكسايت", count: 24 }, { value: "eureka", label: "يوريكا", count: 12 }] },
      { id: "warranty", label: "ضمان الوكيل فقط", options: [{ value: "official", label: "وكيل رسمي", count: 33, checked: true }] },
      { id: "delivery", label: "توصيل اليوم", options: [{ value: "today", label: "يُسلَّم اليوم", count: 19 }] },
    ],
    chartGuidance: {
      title: "وقت مناسب للشراء",
      body: "أقل بـ 8٪ من متوسط 90 يومًا. انخفض السعر 3 مرات خلال آخر 30 يومًا.",
    },
    empty: {
      title: "لا توجد عروض في الكويت حاليًا",
      body: "لم نجد هذا المنتج متوفرًا لدى متجر كويتي. جرّب موديلًا مشابهًا.",
      action: "تصفح منتجات مشابهة",
    },
    categories: [
      { label: "الهواتف", count: 1240, art: "/design/categories/phones.svg" },
      { label: "الحواسيب المحمولة", count: 860, art: "/design/categories/laptops.svg" },
      { label: "التلفزيونات", count: 410, art: "/design/categories/tv.svg" },
    ],
    offers: [
      { store: "إكسايت", mark: "store-xcite", total: 431.4, price: 429.9, delivery: 1.5, eta: "غدًا", warranty: "official" as const, payments: ["KNET", "Apple Pay", "Tabby"], stock: "in" as const, best: true },
      { store: "يوريكا", mark: "store-eureka", total: 434.9, price: 434.9, delivery: 0, eta: "يومان", warranty: "official" as const, payments: ["KNET", "Tabby"], stock: "in" as const },
      { store: "بست", mark: "store-best", total: 441.9, price: 439.9, delivery: 2, eta: "غدًا", warranty: "international" as const, payments: ["KNET", "COD"], stock: "low" as const },
      { store: "بلينك", mark: "store-blink", total: 432.9, price: 429.9, delivery: 3, eta: "3 أيام", warranty: "grey" as const, payments: ["KNET", "Apple Pay"], stock: "in" as const },
    ],
  },
} satisfies Record<Locale, unknown>;

const chartPoints = [452.9, 468.5, 461.2, 455.1, 441.8, 447.3, 436.4, 432.2, 438.9, 429.9];
const series = [
  { days: 30 as const, points: chartPoints.map((value, i) => ({ label: String(i + 1), value })) },
  { days: 90 as const, points: chartPoints.map((value, i) => ({ label: String(i * 9 + 1), value })) },
  { days: 365 as const, points: chartPoints.map((value, i) => ({ label: String(i * 36 + 1), value })) },
];

function Specimen({ label, children, wide = false }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? "lg:col-span-2" : undefined}>
      <div className="mb-1.5 text-[11px] font-semibold text-ink-subtle">{label}</div>
      <div className="rounded-lg border border-line bg-surface p-3">{children}</div>
    </div>
  );
}

function LocaleBlock({ locale, dark }: { locale: Locale; dark: boolean }) {
  const t = copy[locale];
  const dir = locale === "ar" ? "rtl" : "ltr";
  const mark = (name: string) => `/design/stores/${name}.svg`;

  return (
    <section dir={dir} lang={locale} className={locale === "ar" ? "font-arabic" : undefined}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="text-[15px] font-semibold text-ink">
          {locale === "ar" ? "العربية — 375 و1440" : "English — 375 and 1440"}
        </div>
        <span className="numeric rounded-xs bg-surface-sunken px-2 py-1 text-[11px] font-semibold text-ink-muted">
          {dark ? t.dark : t.light}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Specimen label={t.names.productCard}>
          <div className="grid max-w-[360px] grid-cols-2 gap-3">
            <ProductCard
              locale={locale}
              productId="design-air-fryer"
              href="#"
              title={t.productTitle}
              price={24.9}
              was={30.4}
              stores={[
                { name: t.stores[0], markSrc: mark("store-xcite") },
                { name: t.stores[1], markSrc: mark("store-eureka") },
                { name: t.stores[2], markSrc: mark("store-best") },
              ]}
              imageSrc="/design/categories/appliances.svg"
              imageAlt={t.productTitle}
              fallbackSrc="/design/categories/appliances.svg"
              official
              deliveryToday
            />
            <ProductCard
              locale={locale}
              productId="design-iphone"
              href="#"
              title={locale === "ar" ? "آيفون 17 برو 256 غيغابايت" : "iPhone 17 Pro 256GB"}
              price={429.9}
              stores={[
                { name: t.stores[0], markSrc: mark("store-xcite") },
                { name: t.stores[1], markSrc: mark("store-eureka") },
              ]}
              imageSrc="/design/categories/phones.svg"
              imageAlt={locale === "ar" ? "آيفون 17 برو" : "iPhone 17 Pro"}
              fallbackSrc="/design/categories/phones.svg"
              variantCount={6}
            />
          </div>
        </Specimen>

        <Specimen label={t.names.priceTag}>
          <div className="flex flex-col gap-3">
            <PriceTag amount={429.9} was={469.9} locale={locale} size="card" />
            <PriceTag amount={24.9} was={28.9} locale={locale} size="deal" />
            <PriceTag amount={429.9} locale={locale} size="pdp" showDiscount={false} />
          </div>
        </Specimen>

        <Specimen label={t.names.storeBadge}>
          <div className="flex flex-col gap-2.5">
            {[0, 1, 2, 3].map((i) => (
              <StoreBadge key={i} name={t.stores[i]} markSrc={mark(["store-xcite", "store-eureka", "store-best", "store-blink"][i])} locale={locale} rating={4.6} />
            ))}
            <StoreBadge name={locale === "ar" ? "متجر بلا شعار" : "Store without a mark"} locale={locale} size="wordmark" />
          </div>
        </Specimen>

        <Specimen label={t.names.offerRow} wide>
          <div className="flex flex-col gap-3">
            {t.offers.map((offer) => (
              <OfferRow
                key={offer.store}
                locale={locale}
                store={{ name: offer.store, markSrc: mark(offer.mark) }}
                total={offer.total}
                price={offer.price}
                delivery={offer.delivery}
                eta={offer.eta}
                warranty={offer.warranty}
                payments={offer.payments}
                stock={offer.stock}
                best={offer.best}
                href="#"
              />
            ))}
          </div>
        </Specimen>

        <Specimen label={t.names.variantPicker}>
          <VariantPicker
            locale={locale}
            groups={[
              {
                id: "storage",
                label: t.variantStorage,
                hint: t.choose,
                kind: "chip",
                options: [
                  { value: "256", label: "256GB" },
                  { value: "512", label: "512GB" },
                  { value: "1024", label: "1TB", disabled: true, reason: t.outOfStockKuwait },
                ],
              },
              {
                id: "colour",
                label: t.variantColour,
                hint: locale === "ar" ? "برتقالي كوني" : "Cosmic Orange",
                kind: "swatch",
                options: [
                  { value: "orange", label: locale === "ar" ? "برتقالي كوني" : "Cosmic Orange", swatch: "#C56A2E" },
                  { value: "black", label: locale === "ar" ? "أسود" : "Black", swatch: "#2A2320" },
                  { value: "teal", label: locale === "ar" ? "أزرق مخضر" : "Teal", swatch: "#0E5C55" },
                  { value: "sand", label: locale === "ar" ? "رملي" : "Sand", swatch: "#D6C7B4" },
                ],
              },
            ]}
          />
        </Specimen>

        <Specimen label={t.names.filterSheet}>
          <div className="relative h-[760px] w-full max-w-[375px] overflow-hidden rounded-lg border border-line bg-surface-sunken">
            <FilterSheet locale={locale} facets={t.facets} resultCount={128} contained />
          </div>
        </Specimen>

        <Specimen label={t.names.priceHistory} wide>
          <PriceHistoryChart locale={locale} series={series} average={452.9} guidance={t.chartGuidance} />
        </Specimen>

        <Specimen label={t.names.alertButton}>
          <div className="flex flex-col gap-4">
            <AlertButton locale={locale} variant="filled" />
            <AlertButton locale={locale} variant="outline" initialState="created" />
          </div>
        </Specimen>

        <Specimen label={t.names.categoryTile}>
          <div className="grid max-w-[520px] grid-cols-3 gap-2">
            {t.categories.map((category) => (
              <CategoryTile key={category.label} locale={locale} href="#" label={category.label} count={category.count} illustrationSrc={category.art} />
            ))}
          </div>
        </Specimen>

        <Specimen label={t.names.dealCard}>
          <div className="max-w-[280px]">
            <DealCard
              locale={locale}
              href="#"
              title={t.dealTitle}
              now={429.9}
              was={469.9}
              dropLabel={t.dropLabel}
              store={{ name: t.stores[0], markSrc: mark("store-xcite") }}
              imageSrc="/design/categories/phones.svg"
              imageAlt={t.dealTitle}
              fallbackSrc="/design/categories/phones.svg"
            />
          </div>
        </Specimen>

        <Specimen label={t.names.emptyState}>
          <EmptyState
            title={t.empty.title}
            body={t.empty.body}
            actionLabel={t.empty.action}
            href="#"
            illustrationSrc="/design/categories/appliances.svg"
          />
        </Specimen>

        <Specimen label={t.names.skeleton}>
          <div className="max-w-[360px]">
            <Skeleton locale={locale} count={2} />
          </div>
        </Specimen>
      </div>
    </section>
  );
}

export default async function DesignPage({ searchParams }: DesignPageProps) {
  const { theme } = await searchParams;
  const dark = theme === "dark";

  return (
    <main
      className={`${dark ? "dark" : ""} min-h-screen bg-canvas px-4 py-8 font-sans text-ink md:px-8`}
      data-theme={dark ? "dark" : "light"}
    >
      <div className="mx-auto max-w-[1200px]">
        <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="mb-1 text-[12px] font-semibold text-primary">{copy.en.kicker}</div>
            <div role="heading" aria-level={1} className="text-[30px] font-semibold leading-tight text-ink">
              {copy.en.title}
            </div>
            <p className="mt-2 max-w-[62ch] text-[13px] leading-[1.55] text-ink-muted">{copy.en.lead}</p>
          </div>
          <div className="flex items-center gap-2 rounded-md border border-line bg-surface p-1">
            <a href="/design" className={`rounded-sm px-3 py-1.5 text-[12px] font-semibold ${!dark ? "bg-surface-sunken text-ink" : "text-ink-muted"}`}>
              {copy.en.light}
            </a>
            <a href="/design?theme=dark" className={`rounded-sm px-3 py-1.5 text-[12px] font-semibold ${dark ? "bg-surface-sunken text-ink" : "text-ink-muted"}`}>
              {copy.en.dark}
            </a>
          </div>
        </div>

        <div className="flex flex-col gap-12">
          <LocaleBlock locale="en" dark={dark} />
          <LocaleBlock locale="ar" dark={dark} />
        </div>
      </div>
    </main>
  );
}
