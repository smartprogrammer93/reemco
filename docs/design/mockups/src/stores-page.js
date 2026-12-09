/* Store marks: the 28-store logo sheet, product cards, offer rows and a store
 * page, drawn with the shipped files in public/stores (see docs/design/stores.md). */

import { icon, money, esc, productArt, storeLogo, storeMark, stores } from "./assets.js";
import { STORE_LOGOS } from "./store-logos.js";
import { T } from "./strings.js";
import { header, freshness, footer, productCard, offerRow } from "./components.js";

const page = (lang, body) => `
<div class="page ${lang === "ar" ? "rtl" : ""}" dir="${lang === "ar" ? "rtl" : "ltr"}">
${header(lang, T[lang])}
${body}
${footer(T[lang], lang)}
</div>`;

const S = {
  en: {
    title: "Every Kuwait store",
    intro: "One mark per store, drawn from the store's own published logo. Wordmarks for offer rows and store pages; square tiles for cards at 16–24 px.",
    sheet: "The logo set — 28 active stores",
    sheetNote: "Tiles at 64 / 32 / 24 / 16 px on white and light grey; wordmarks on light and dark. Sources are listed in docs/design/stores.md.",
    cards: "Product cards",
    cardsNote: "The store row uses the square tiles; the price stays the hero.",
    offers: "Offer rows",
    offersNote: "The wordmark sits in the 96 × 40 slot; the total (price + delivery) is the sort key.",
    storePage: "Store page",
    storePageNote: "Store header, facts and that store's offers, with the same marks.",
    best: "Best total",
    official: "Official agent",
    international: "International",
    grey: "Grey import",
    inStock: "In stock",
    go: "Go to store",
    delivery: "Delivery",
    warranty: "Warranty",
    payment: "Payment",
    rating: "4.6",
    reviews: "2,140 reviews",
    storeFacts: ["Free delivery over KD 15.000", "Official agent warranty", "KNET, Apple Pay, Tabby"],
    allOffers: "All offers at this store",
    atStores: (n) => `at ${n} stores`,
    from: "from",
    kuwait: "Kuwait store",
  },
  ar: {
    title: "كل متجر في الكويت",
    intro: "علامة واحدة لكل متجر، مأخوذة من شعار المتجر المنشور. الشعارات الكاملة لصفوف العروض وصفحات المتاجر، والمربعات للبطاقات بحجم 16–24 بكسل.",
    sheet: "مجموعة الشعارات — 28 متجرًا نشطًا",
    sheetNote: "المربعات بحجم 64 / 32 / 24 / 16 بكسل على الأبيض والرمادي الفاتح؛ والشعارات الكاملة على الفاتح والداكن. المصادر في docs/design/stores.md.",
    cards: "بطاقات المنتجات",
    cardsNote: "صف المتاجر يستخدم المربعات؛ السعر يبقى البطل.",
    offers: "صفوف العروض",
    offersNote: "الشعار في خانة 96 × 40؛ الإجمالي (السعر + التوصيل) هو أساس الترتيب.",
    storePage: "صفحة المتجر",
    storePageNote: "ترويسة المتجر وبياناته وعروضه، بالعلامات نفسها.",
    best: "أفضل إجمالي",
    official: "وكيل رسمي",
    international: "دولي",
    grey: "استيراد رمادي",
    inStock: "متوفر",
    go: "إلى المتجر",
    delivery: "التوصيل",
    warranty: "الضمان",
    payment: "الدفع",
    rating: "4.6",
    reviews: "2,140 تقييمًا",
    storeFacts: ["توصيل مجاني فوق 15.000 د.ك", "ضمان الوكيل الرسمي", "كي نت، آبل باي، تابي"],
    allOffers: "كل العروض في هذا المتجر",
    atStores: (n) => `في ${n} متاجر`,
    from: "من",
    kuwait: "متجر كويتي",
  },
};

const tileRow = (slug, lang) => `
  <div class="sheetcard">
    <div class="sheethead"><b>${esc(lang === "ar" ? STORE_LOGOS[slug].nameAr : STORE_LOGOS[slug].name)}</b><span>${slug}</span></div>
    <div class="tilerow on-white">${[64, 32, 24, 16].map((px) => storeMark(slug, px)).join("")}</div>
    <div class="tilerow on-grey">${[64, 32, 24, 16].map((px) => storeMark(slug, px)).join("")}</div>
    <div class="wordrow on-white">${storeLogo(slug, { height: 28 })}</div>
    <div class="wordrow on-dark">${STORE_LOGOS[slug].ink === "light" ? storeLogo(slug, { height: 28 }) : storeMark(slug, 32)}</div>
  </div>`;

const CARD_ITEMS = [
  ["Apple iPhone 17 Pro 256 GB", 429.9, 469.9, 6, ["xcite", "jarir-kw", "best"], ["deal", "official"], "phone"],
  ["Samsung Galaxy S26 Ultra 256 GB", 349.9, 349.9, 5, ["xcite", "jarir-kw", "best"], ["official"], "phone"],
  ["Dyson V15 Detect Absolute", 189.9, 229.9, 4, ["best", "xcite", "blink"], ["deal", "official"], "appliances"],
  ["Nintendo Switch 2", 129.9, 139.9, 3, ["quadra", "blink", "xcite"], ["official"], "gaming"],
];

const OFFERS = [
  ["jarir-kw", 429.9, 1.5, "tomorrow", "official", "KNET", "in"],
  ["xcite", 439.9, 0, "tomorrow", "official", "KNET · Tabby", "in"],
  ["best", 444.9, 2, "2 days", "international", "KNET · COD", "in"],
  ["blink", 449.9, 1, "today", "grey", "KNET", "low"],
];

export function storesPage(lang) {
  const t = S[lang];
  const tt = {
    ...t,
    bestBadge: t.best,
    warranty: { official: t.official, international: t.international, grey: t.grey },
    inStock: t.inStock,
    lowStock: lang === "ar" ? "آخر قطع" : "Last units",
    go: t.go,
    from: t.from,
    atStores: t.atStores,
  };
  const sheet = stores.map((s) => tileRow(s.slug, lang)).join("");
  const cards = CARD_ITEMS.map((c) => productCard(c, lang, tt)).join("");
  const offers = OFFERS.map((o, i) => offerRow(o, i, lang, tt, i === 0)).join("");
  const store = STORE_LOGOS["jarir-kw"];
  const storeCards = CARD_ITEMS.slice(0, 4).map((c) => productCard(c, lang, tt)).join("");
  const STORE_OFFERS = [
    ["jarir-kw", 429.9, 1.5, "tomorrow", "official", "KNET", "in"],
    ["jarir-kw", 349.9, 1.5, "tomorrow", "official", "KNET", "in"],
    ["jarir-kw", 189.9, 1.5, "2 days", "official", "KNET · Tabby", "in"],
    ["jarir-kw", 129.9, 1.5, "tomorrow", "official", "KNET", "low"],
  ];
  const storeOffers = STORE_OFFERS.map((o, i) => `<div class="storeoffer"><div class="so-title">${esc(CARD_ITEMS[i][0])}</div>${offerRow(o, i, lang, tt, i === 0)}</div>`).join("");

  return page(lang, `
<main>
  <section class="section">
    <div class="wrap">
      <h1 class="pagetitle">${t.title}</h1>
      <p class="pagesub">${t.intro}</p>
    </div>
  </section>

  <section class="section">
    <div class="wrap">
      <div class="sechead"><h2>${t.sheet}</h2><span>${stores.length}</span></div>
      <p class="secnote">${t.sheetNote}</p>
      <div class="sheetgrid">${sheet}</div>
    </div>
  </section>

  <section class="section">
    <div class="wrap">
      <div class="sechead"><h2>${t.cards}</h2><span>${t.cardsNote}</span></div>
      <div class="grid cards">${cards}</div>
    </div>
  </section>

  <section class="section">
    <div class="wrap">
      <div class="sechead"><h2>${t.offers}</h2><span>${t.offersNote}</span></div>
      <div class="offers">${offers}</div>
    </div>
  </section>

  <section class="section">
    <div class="wrap">
      <div class="sechead"><h2>${t.storePage}</h2><span>${t.storePageNote}</span></div>
      <div class="storehero">
        <div class="storebrand">
          ${storeMark("jarir-kw", 64)}
          <div>
            <h2>${lang === "ar" ? store.nameAr : store.name}</h2>
            <p class="muted">${t.kuwait} · ${icon("star", 11)} ${t.rating} · ${t.reviews}</p>
          </div>
        </div>
        <div class="storelogo">${storeLogo("jarir-kw", { height: 32 })}</div>
        <div class="storefacts">
          ${t.storeFacts.map((f) => `<span class="badge badge-neutral">${icon("check", 11)} ${f}</span>`).join("")}
        </div>
      </div>
      <div class="grid cards">${storeCards}</div>
      <h3 class="subhead">${t.allOffers}</h3>
      <div class="offers">${storeOffers}</div>
    </div>
  </section>
</main>`);
}
