/* Department imagery: the photo treatment on a department header, category
 * tiles and a mixed-store-photo comparison, with real catalog photos. */

import { icon, esc } from "./assets.js";
import { header, footer, productCard } from "./components.js";
import { PHOTOS } from "./photo-catalog.js";
import { T } from "./strings.js";

const img = (file) => `/assets/photos/${file.endsWith(".webp") ? file : file + ".webp"}`;
const find = (cat, file) => PHOTOS[cat].products.find((p) => p.file === file || p.file === file + ".webp") || PHOTOS[cat].products[0];

const TOTALS = { electronics: 42052, "home-furniture": 20097, fashion: 33749, "beauty-care": 38580, groceries: 35024, "pharmacy-health": 5284, toys: 13048 };

const DEPTS = [
  { slug: "electronics", nameEn: "Electronics", nameAr: "الإلكترونيات", art: "phones-0", cat: "phones" },
  { slug: "home-furniture", nameEn: "Home & furniture", nameAr: "المنزل والأثاث", art: "furniture-4", cat: "furniture" },
  { slug: "fashion", nameEn: "Fashion", nameAr: "الأزياء", art: "shoes-4", cat: "shoes" },
  { slug: "beauty-care", nameEn: "Beauty", nameAr: "الجمال", art: "beauty-4", cat: "beauty" },
  { slug: "groceries", nameEn: "Grocery", nameAr: "البقالة", art: "grocery-0", cat: "grocery" },
  { slug: "pharmacy-health", nameEn: "Pharmacy & health", nameAr: "الصيدلية والصحة", art: "pharmacy-0", cat: "pharmacy" },
  { slug: "toys", nameEn: "Toys, kids & more", nameAr: "الألعاب والأطفال والمزيد", art: "toys-games-4", cat: "toys-games" },
];

const MIXED = [
  { file: "phones-0", cat: "phones", bg: "White studio" },
  { file: "furniture-1", cat: "furniture", bg: "Grey studio" },
  { file: "tv-0", cat: "tv", bg: "Coloured backdrop" },
  { file: "furniture-5", cat: "furniture", bg: "Black backdrop" },
  { file: "beauty-4", cat: "beauty", bg: "Transparent cut-out" },
  { file: "toys-games-2", cat: "toys-games", bg: "Boxed packshot" },
  { file: "shoes-4", cat: "shoes", bg: "Grey studio" },
  { file: "laptops-2", cat: "laptops", bg: "Coloured marketing render" },
];

const S = {
  en: {
    title: "Department imagery",
    intro: "How a real catalog product photo sits on a department header and a category tile, so photos from different Kuwait stores read as one system.",
    deptHead: "Department header",
    deptNote: "The representative photo is the catalog image of the department's top product by store count — here the Apple iPhone 17 Pro, KD 322.900, at 12 Kuwait stores.",
    products: "Top in Electronics",
    tiles: "Category tiles",
    tilesNote: "One plate, one inset, one radius, at 88 px (390) and 120 px (1440). The art box never changes with the photo or the label. Counts are the live department counts (/d/<slug>, read 2026-12-09).",
    mixed: "Mixed store photos",
    mixedNote: "The same plate and inset applied to white, grey, coloured and black store backgrounds. Raw photo on the left, treated tile on the right.",
    raw: "As the store publishes it",
    treated: "On the Reemco plate",
    fallback: "Fallback",
    fallbackNote: "No usable product photo: the department's committed illustration, never a blank box.",
    rules: "Rules",
    rulesList: [
      "Never crop or stretch a product photo: contained, centred, 80 % inset.",
      "Plate is --color-photo (white in light, warm off-white in dark); multiply blend dissolves white studio backgrounds.",
      "Edge mask fades the outer 12 % so coloured or black backdrops do not end in a hard rectangle.",
      "Labels and counts are HTML, never baked into the photo; the photo is never mirrored in RTL.",
      "320 px WebP for tiles, 640 px for the header plate; no upscaling beyond 2×.",
    ],
    productsLabel: "products",
    storesLabel: "stores",
    viewDept: "Browse Electronics",
    count: "42,052 products · 17 Kuwait stores",
    alt: "iPhone 17 Pro",
  },
  ar: {
    title: "صور الأقسام",
    intro: "كيف تُعرض صورة منتج حقيقية من الكتالوج في ترويسة القسم وفي مربع الفئة، لتظهر صور المتاجر الكويتية المختلفة كمنظومة واحدة.",
    deptHead: "ترويسة القسم",
    deptNote: "الصورة التمثيلية هي صورة الكتالوج لأعلى منتج في القسم بعدد المتاجر — هنا آيفون 17 برو، 322.900 د.ك، في 12 متجرًا كويتيًا.",
    products: "الأكثر رواجًا في الإلكترونيات",
    tiles: "مربعات الفئات",
    tilesNote: "سطح واحد، وهامش واحد، واستدارة واحدة، بحجم 88 بكسل (390) و120 بكسل (1440). مساحة الصورة لا تتغير مع الصورة أو العنوان. الأعداد هي أعداد الأقسام الحية (/d/<slug>، قُرئت في 2026-12-09).",
    mixed: "صور متاجر مختلطة",
    mixedNote: "السطح والهامش نفسهما على خلفيات بيضاء ورمادية وملوّنة وسوداء. الصورة الأصلية على اليسار والمربع المعالج على اليمين.",
    raw: "كما ينشرها المتجر",
    treated: "على سطح ريمكو",
    fallback: "البديل",
    fallbackNote: "لا توجد صورة منتج صالحة: رسم القسم المعتمد، وليس مربعًا فارغًا أبدًا.",
    rules: "القواعد",
    rulesList: [
      "لا قص ولا تمدد لصورة المنتج: داخل الإطار، في الوسط، بهامش 80٪.",
      "السطح هو --color-photo (أبيض في الفاتح، عاجي دافئ في الداكن)؛ دمج multiply يذيب الخلفيات البيضاء.",
      "قناع الحواف يذيب 12٪ الخارجية كي لا تنتهي الخلفيات الملوّنة أو السوداء بمستطيل حاد.",
      "العناوين والأعداد HTML وليست داخل الصورة؛ ولا تُعكس الصورة في الاتجاه من اليمين إلى اليسار.",
      "WebP بحجم 320 بكسل للمربعات و640 بكسل لترويسة القسم؛ بلا تكبير يتجاوز الضعف.",
    ],
    productsLabel: "منتجًا",
    storesLabel: "متجرًا",
    viewDept: "تصفح الإلكترونيات",
    count: "42,052 منتجًا · 17 متجرًا كويتيًا",
    alt: "آيفون 17 برو",
  },
};

const tile = (d, lang, t) => {
  const name = lang === "ar" ? d.nameAr : d.nameEn;
  return `<a class="cat-tile" href="#" aria-label="${esc(name)}">
    <span class="cat-plate"><img src="${img(d.art)}" alt=""></span>
    <span class="cat-label">${esc(name)}</span>
    <span class="cat-count">${TOTALS[d.slug].toLocaleString("en-US")} ${t.productsLabel}</span>
  </a>`;
};

export function photosPage(lang) {
  const t = S[lang];
  const tt = { ...t, bestBadge: "Best total", warranty: { official: "Official agent", international: "International", grey: "Grey import" }, inStock: "In stock", lowStock: "Last units", go: "Go to store", from: lang === "ar" ? "من" : "from", atStores: (n) => (lang === "ar" ? `في ${n} متاجر` : `at ${n} stores`) };
  const top = ["phones-0", "phones-1", "phones-4", "laptops-1"].map((f) => {
    const p = find(f.startsWith("phones") ? "phones" : "laptops", f);
    return [p.title, Number(p.lowestPriceKwd), Number(p.lowestPriceKwd), p.storeCount || 2, ["xcite", "jarir-kw", "best"], ["official"], f.startsWith("phones") ? "phone" : "laptops", img(f)];
  });
  const cards = top.map((c) => productCard(c, lang, tt)).join("");
  const tiles = DEPTS.map((d) => tile(d, lang, t)).join("");
  const mixed = MIXED.map((m) => {
    const p = find(m.cat, m.file);
    return `<div class="mixcard">
      <div class="mixhead">${esc(p.title).slice(0, 46)}<span>${m.bg}</span></div>
      <div class="mixrow">
        <div class="raw"><img src="${img(m.file)}" alt=""></div>
        <div class="plate"><img src="${img(m.file)}" alt=""></div>
      </div>
      <div class="mixcap"><span>${t.raw}</span><span>${t.treated}</span></div>
    </div>`;
  }).join("");

  return `<div class="page ${lang === "ar" ? "rtl" : ""}" dir="${lang === "ar" ? "rtl" : "ltr"}">
${header(lang, T[lang])}
<main>
  <section class="section"><div class="wrap">
    <h1 class="pagetitle">${t.title}</h1>
    <p class="pagesub">${t.intro}</p>
  </div></section>

  <section class="section"><div class="wrap">
    <div class="sechead"><h2>${t.deptHead}</h2><span>${t.deptNote}</span></div>
    <div class="depthead">
      <div class="deptcopy">
        <div class="eyebrow">${lang === "ar" ? "قسم" : "Department"}</div>
        <h2>${lang === "ar" ? "الإلكترونيات" : "Electronics"}</h2>
        <p class="muted">${t.count}</p>
        <a class="btn btn-primary" href="#">${t.viewDept} ${icon("arrowRight", 15)}</a>
      </div>
      <div class="deptplate"><img src="${img("phones-0")}" alt="${esc(t.alt)}"></div>
    </div>
    <h3 class="subhead">${t.products}</h3>
    <div class="grid cards">${cards}</div>
  </div></section>

  <section class="section"><div class="wrap">
    <div class="sechead"><h2>${t.tiles}</h2><span>${t.tilesNote}</span></div>
    <div class="cattiles">${tiles}</div>
  </div></section>

  <section class="section"><div class="wrap">
    <div class="sechead"><h2>${t.mixed}</h2><span>${t.mixedNote}</span></div>
    <div class="mixgrid">${mixed}</div>
  </div></section>

  <section class="section"><div class="wrap">
    <div class="sechead"><h2>${t.fallback}</h2><span>${t.fallbackNote}</span></div>
    <div class="fallbackrow">
      <a class="cat-tile" href="#"><span class="cat-plate"><img src="${img("pharmacy-0")}" alt=""></span><span class="cat-label">${lang === "ar" ? "الصيدلية والصحة" : "Pharmacy & health"}</span><span class="cat-count">5,284 ${t.productsLabel}</span></a>
      <a class="cat-tile" href="#"><span class="cat-plate fallback"><svg viewBox="0 0 480 480" aria-hidden="true"><rect width="480" height="480" rx="96" fill="var(--brand-100)"/><path d="M112 210h256l-30 158H142z" fill="none" stroke="var(--brand-700)" stroke-width="14" stroke-linejoin="round"/><path d="M150 210c0-42 28-70 62-70M250 210c0-42 28-70 62-70" fill="none" stroke="var(--accent-500)" stroke-width="14" stroke-linecap="round"/><rect x="180" y="240" width="44" height="84" rx="10" fill="none" stroke="var(--accent-500)" stroke-width="14"/><circle cx="286" cy="286" r="34" fill="none" stroke="var(--accent-500)" stroke-width="14"/></svg></span><span class="cat-label">${lang === "ar" ? "البقالة" : "Grocery"}</span><span class="cat-count">${lang === "ar" ? "لا صورة صالحة" : "No usable photo"}</span></a>
      <div class="rulecard"><h3>${t.rules}</h3><ul>${t.rulesList.map((r) => `<li>${r}</li>`).join("")}</ul></div>
    </div>
  </div></section>
</main>
${footer(T[lang], lang)}
</div>`;
}
