/* Screen designs: Home, Results, Product, Category, Deals, plus the component
 * specimen sheet. Each builder is layout-only and consumes the shared tokens. */

import { icon, money, esc, productArt, storeLogo, storeMark, categoryArt, stores, HOME_STORES } from "./assets.js";
import {
  header, freshness, footer, priceTag, storeBadge, productCard, dealCard,
  categoryTile, chart, offerRow, variantPicker, alertButton, emptyState,
  skeleton, filterSheet,
} from "./components.js";

const page = (lang, t, body, extraClass = "") => `
<div class="page ${extraClass}" dir="${lang === "ar" ? "rtl" : "ltr"}">
${header(lang, t)}${freshness(t)}${body}${footer(t)}
</div>`;

/* ------------------------------------------------------------------- HOME */
export function home(lang, t) {
  const h = t.home;
  const catTiles = h.cats.map((c) => categoryTile(c, lang, t)).join("");
  const drops = h.drops.map((d) => dealCard(d, lang, t.deals)).join("");
  const trending = h.trendingList.map((r, i) => `<a class="trendrow" href="#">
    <span class="rank numeric">${i + 1}</span>
    <img src="${productArt(r[2], r[3], r[4])}" alt="" loading="lazy">
    <span class="tp"><strong>${r[0]}</strong><span class="numeric">${r[1]}</span></span>
    <span class="muted">${icon("chevronRight", 18)}</span></a>`).join("");
  const storeStrip = HOME_STORES.map((slug) => stores.find((x) => x.slug === slug)).map((s) => `<span class="store">${storeLogo(s.slug)}</span>`).join("");
  const steps = h.steps.map((s, i) => `<div class="step"><div class="n numeric">${i + 1}</div><h3>${s[0]}</h3><p>${s[1]}</p></div>`).join("");

  return page(lang, t, `
<main>
  <section class="hero"><div class="wrap">
    <div class="hero-copy">
      <div class="eyebrow">${h.eyebrow}</div>
      <h1>${h.h1}</h1>
      <p class="sub">${h.sub}</p>
      <div class="searchbox">
        <span class="field">${icon("search", 20)}<input placeholder="${t.searchPlaceholder}" aria-label="${t.searchPlaceholder}"></span>
        <a class="btn btn-accent" href="#">${t.searchBtn}</a>
      </div>
      <div class="chips">${h.chips.map((c) => `<span class="chip">${c}</span>`).join("")}</div>
    </div>
    <div class="hero-visual" aria-hidden="true">
      <div class="offer-mini back">
        <div class="mini-row"><strong>Dyson V15 Detect</strong><span class="badge badge-accent">−17 %</span></div>
        <div class="mini-price numeric">${money(lang, 189.9)}</div>
      </div>
      <div class="offer-mini front">
        <div class="mini-row"><strong>iPhone 17 Pro 256GB</strong><span class="badge badge-accent">−9 %</span></div>
        <div class="mini-price numeric">${money(lang, 429.9)}</div>
        <div class="mini-was numeric">${lang === "ar" ? "كان" : "was"} ${money(lang, 469.9)}</div>
        <div class="mini-stores">
          <span class="storemini">${storeMark("xcite", 14)}</span>
          <span class="storemini">${storeMark("eureka", 14)}</span>
          <span class="storemini">${storeMark("best", 14)}</span>
          <span class="mini-count">${lang === "ar" ? "في 7 متاجر" : "at 7 stores"}</span>
        </div>
        <div class="mini-trust"><span class="badge badge-official">${icon("shield", 11)} ${lang === "ar" ? "وكيل رسمي" : "Official warranty"}</span>
          <span class="mini-total">${lang === "ar" ? "أفضل سعر إجمالي" : "Best total price"}</span></div>
      </div>
    </div>
  </div></section>

  <div class="wrap">
    <section class="section">
      <div class="section-head"><div><h2>${h.catsTitle}</h2><div class="sub">${h.catsSub}</div></div>
        <a class="link" href="#">${lang === "ar" ? "كل الفئات" : "All categories"} ${icon("chevronRight", 14)}</a></div>
      <div class="catgrid">${catTiles}</div>
    </section>

    <section class="section">
      <div class="section-head"><div><h2>${h.dropsTitle}</h2><div class="sub">${h.dropsSub}</div></div>
        <a class="link" href="#">${h.seeAll} ${icon("chevronRight", 14)}</a></div>
      <div class="dealrow">${drops}</div>
    </section>

    <section class="section">
      <div class="twocol">
        <div>
          <div class="section-head"><div><h2>${h.trending}</h2></div></div>
          <div class="trendlist">${trending}</div>
        </div>
        <div class="retailercard">
          <h3>${h.retailers}</h3><p>${h.retailersSub}</p>
          <div class="strip">${storeStrip}</div>
        </div>
      </div>
    </section>

    <section class="section">
      <div class="section-head"><div><h2>${h.how}</h2></div></div>
      <div class="steps">${steps}</div>
    </section>
  </div>
</main>`, "home");
}

/* ---------------------------------------------------------------- RESULTS */
export function results(lang, t) {
  const r = t.results;
  const cards = r.cards.map((c) => productCard(c, lang, r)).join("");
  return page(lang, t, `
<main>
  <div class="wrap">
    <div class="crumbs">${r.crumb.map((c, i) => `${i ? icon("chevronRight", 12) : ""}<span>${c}</span>`).join("")}</div>
    <div class="results-head"><h1>${r.h1}</h1><div class="quiet-line">${r.quiet}</div></div>
    <div class="controls">
      <div class="chips">${r.filters.map((f, i) => `<button class="chip ${i === 0 ? "active" : ""}">${f} ${icon("chevronDown", 13)}</button>`).join("")}</div>
      <button class="filterbtn">${icon("filter", 15)} ${r.filterBtn}</button>
      <span class="spacer"></span>
      <button class="sortbtn">${icon("sort", 15)} ${r.sort} ${icon("chevronDown", 13)}</button>
    </div>
    <div class="resultbar"><span class="count">${r.quiet.split(" · ")[0]}</span></div>
    <div class="grid-results" style="margin-block-start:16px">${cards}</div>
    <div style="display:grid;place-items:center;margin-block-start:24px"><a class="btn btn-ghost" href="#">${r.loadMore}</a></div>
  </div>
</main>`, "results");
}

/* ---------------------------------------------------------------- PRODUCT */
export function product(lang, t) {
  const p = t.product;
  const offers = p.offers.map((o, i) => offerRow(o, i, lang, p, i === 0)).join("");
  const similar = p.similarCards.map((c) => `<article class="pcard">
    <div class="media"><img src="${productArt(c[2], c[3], c[4])}" alt="${esc(c[0])}" loading="lazy"></div>
    <div class="body"><h3>${esc(c[0])}</h3><span class="now numeric">${money(lang, c[1])}</span>
      <span class="stores">${t.results.atStores(4)}</span>
      <div class="logos">${["xcite", "eureka", "best"].map((l) => `<span class="storemini">${storeMark(l, 13)}</span>`).join("")}</div>
    </div></article>`).join("");

  return page(lang, t, `
<main>
  <div class="wrap"><div class="crumbs">${p.crumb.map((c, i) => `${i ? icon("chevronRight", 12) : ""}<span>${c}</span>`).join("")}</div></div>
  <div class="wrap pdp">
    <div class="gallery">
      <div class="main"><img src="${productArt("phone", "#C26A3D", "#9A4A26")}" alt="${esc(p.title)}"></div>
      <div class="thumbs">
        ${[["#C26A3D", "#9A4A26"], ["#2A2320", "#120F0D"], ["#D6C7B4", "#A89680"], ["#0E5C55", "#073B36"]].map((c, i) => `<div class="t ${i === 0 ? "active" : ""}"><img src="${productArt("phone", c[0], c[1])}" alt=""></div>`).join("")}
      </div>
    </div>
    <div class="pdp-info">
      <h1 class="pdp-title">${p.title}</h1>
      <div class="pdp-sub">${p.sub}</div>
      <div class="rating"><span class="stars">★★★★★</span> ${p.rating}</div>
      ${variantPicker(lang, p)}
      <div class="buybox">
        <span class="best-label">${p.bestLabel}</span>
        <div class="best-price numeric">${money(lang, 431.4)}</div>
        <div class="best-store">${storeMark("xcite", 18)} ${p.bestStore}</div>
        <div class="delivery">${icon("truck", 14)} ${p.bestDelivery}</div>
        <a class="btn btn-primary btn-block" href="#">${p.cta}</a>
        <div class="trustrow">${p.trust.map((x) => `<span class="badge badge-official">${icon("check", 11)} ${x}</span>`).join("")}</div>
      </div>
    </div>
  </div>

  <div class="wrap">
    <div class="pdp-lower">
      <div class="offers">
        <div class="offers-head"><div><h2>${p.offersTitle}</h2><div class="sub">${p.offersSub}</div></div>
          <span class="badge badge-neutral">${lang === "ar" ? "4 عروض" : "4 offers"}</span></div>
        ${offers}
      </div>
      <div>
        ${chart(lang, p)}
        ${alertButton(lang, p)}
      </div>
    </div>

    <section class="section">
      <div class="section-head"><h2>${p.similar}</h2></div>
      <div class="similar-grid">${similar}</div>
    </section>
  </div>
</main>`, "product");
}

/* --------------------------------------------------------------- CATEGORY */
export function category(lang, t) {
  const c = t.category;
  const cards = c.products.map((x) => productCard([x[0], x[1], x[1] * 1.12, x[2], x[3], x[4], x[5]], lang, t.results)).join("");
  const guide = c.guide.map((g) => `<div class="card"><h3>${g[0]}</h3><p>${g[1]}</p></div>`).join("");
  const faq = c.faq.map((f) => `<div class="q"><span>${f[0]}</span>${icon("plus", 16)}</div><div class="a">${f[1]}</div>`).join("");
  return page(lang, t, `
<main>
  <div class="wrap">
    <div class="crumbs">${c.crumb.map((x, i) => `${i ? icon("chevronRight", 12) : ""}<span>${x}</span>`).join("")}</div>
    <div class="cat-hero">
      <img src="data:image/svg+xml,${encodeURIComponent(categoryArt.laptops)}" alt="">
      <div><h1>${c.title}</h1><p>${c.sub}</p>
        <div class="inline" style="margin-block-start:10px">
          <span class="badge badge-official">${icon("shield", 11)} ${lang === "ar" ? "وكيل رسمي متاح" : "Official warranty available"}</span>
          <span class="badge badge-neutral">${icon("truck", 11)} ${lang === "ar" ? "توصيل من 12 متجرًا" : "Delivery from 12 stores"}</span>
        </div>
      </div>
    </div>
    <div class="controls">
      <div class="chips">${c.filters.map((f, i) => `<button class="chip ${i === 0 ? "active" : ""}">${f} ${icon("chevronDown", 13)}</button>`).join("")}</div>
      <button class="filterbtn">${icon("filter", 15)} ${t.results.filterBtn}</button>
      <span class="spacer"></span>
      <button class="sortbtn">${icon("sort", 15)} ${t.results.sort} ${icon("chevronDown", 13)}</button>
    </div>
    <section class="section" style="padding-block-start:24px">
      <div class="section-head"><h2>${c.top}</h2></div>
      <div class="grid-results">${cards}</div>
    </section>
    <section class="section">
      <div class="section-head"><h2>${c.guideTitle}</h2></div>
      <div class="guide">${guide}</div>
    </section>
    <section class="section">
      <div class="section-head"><h2>${c.faqTitle}</h2></div>
      <div class="faq">${faq}</div>
    </section>
  </div>
</main>`, "category");
}

/* ------------------------------------------------------------------ DEALS */
export function deals(lang, t) {
  const d = t.deals;
  const items = d.items.map((x) => {
    const [title, now, was, store, seen, kind, c1, c2] = x;
    const off = Math.round((1 - now / was) * 100);
    return `<article class="dealitem">
      <img src="${productArt(kind, c1, c2)}" alt="${esc(title)}" loading="lazy">
      <div>
        <h3>${esc(title)}</h3>
        <div class="storeline">${storeBadge(store, lang, { size: 18, font: 11 })} <span>· ${seen}</span></div>
        <div class="prices"><span class="now numeric">${money(lang, now)}</span><span class="was numeric">${d.was} ${money(lang, was)}</span></div>
        <div class="drop">${icon("check", 11)} ${d.seen} ${seen} · −${off} %</div>
      </div>
      <div class="side"><span class="badge badge-deal numeric">−${off} %</span>
        <div style="margin-block-start:8px"><a class="btn btn-ghost btn-sm" href="#">${lang === "ar" ? "إلى المتجر" : "View store"} ${icon("arrowRight", 14)}</a></div></div>
    </article>`;
  }).join("");

  return page(lang, t, `
<main>
  <div class="wrap">
    <div class="crumbs">${lang === "ar" ? "الرئيسية" : "Home"} ${icon("chevronRight", 12)} <span>${d.title}</span></div>
    <div class="results-head"><h1>${d.title}</h1><div class="quiet-line">${d.sub}</div></div>
    <div class="controls"><div class="chips">${d.chips.map((c, i) => `<button class="chip ${i === 0 ? "active" : ""}">${c}</button>`).join("")}</div>
      <button class="filterbtn">${icon("filter", 15)} ${t.results.filterBtn}</button><span class="spacer"></span>
      <button class="sortbtn">${icon("sort", 15)} ${lang === "ar" ? "الأكبر انخفاضًا" : "Biggest drop"} ${icon("chevronDown", 13)}</button></div>
    <div class="deal-list" style="margin-block-start:12px">${items}</div>
    <div class="note">${icon("info", 20)}<div><strong>${d.noteTitle}</strong><p>${d.note}</p></div></div>
    <div style="display:grid;place-items:center;margin-block-start:24px"><a class="btn btn-ghost" href="#">${d.viewAll}</a></div>
  </div>
</main>`, "deals");
}

/* ------------------------------------------------------ COMPONENT SPECIMEN */
export function components(lang, t) {
  const c = t.components;
  const L = c.labels;
  const sample = t.results.cards[1];
  const block = (span, label, code, inner) => `<div class="spec-block ${span}"><h3>${label}<code>${code}</code></h3>${inner}</div>`;

  const allBadges = stores.map((s) => storeBadge(s.slug, lang, { size: 24, font: 11.5 })).join("");
  return page(lang, t, `
<main class="wrap spec">
  <div class="results-head" style="padding-block:20px 4px"><h1>${c.title}</h1><div class="quiet-line">${c.sub}</div></div>
  <div class="spec-grid">
    ${block("span4", L.productCard, "ProductCard", `<div style="max-width:260px">${productCard(sample, lang, t.results)}</div>`)}
    ${block("span4", L.priceTag, "PriceTag", `<div class="stack">
      ${priceTag(lang, 429.9, 469.9, 9)}
      ${priceTag(lang, 24.9, 28.9, 14)}
      <div class="inline"><span class="tag">${lang === "ar" ? "3 خانات عشرية · أرقام جدولية" : "3 decimals · tabular numerals"}</span></div>
    </div>`)}
    ${block("span4", L.storeBadge, "StoreBadge", `<div class="stack">${allBadges}</div>`)}
    ${block("span12", L.offerRow, "OfferRow", `${t.product.offers.map((o, i) => offerRow(o, i, lang, t.product, i === 0)).join("")}`)}
    ${block("span4", L.variantPicker, "VariantPicker", variantPicker(lang, t.product))}
    ${block("span4", L.filterSheet, "FilterSheet", filterSheet(lang, c))}
    ${block("span4", L.chart, "PriceHistoryChart", chart(lang, t.product))}
    ${block("span4", L.alert, "AlertButton", alertButton(lang, t.product))}
    ${block("span4", L.categoryTile, "CategoryTile", `<div style="max-width:200px">${categoryTile(t.home.cats[0], lang, t)}</div>`)}
    ${block("span4", L.dealCard, "DealCard", `<div style="max-width:260px">${dealCard(t.home.drops[0], lang, t.deals)}</div>`)}
    ${block("span6", L.empty, "EmptyState", emptyState(lang, t.components))}
    ${block("span6", L.skeleton, "Skeleton", `<div class="stack"><div class="skel-line" style="height:14px;width:60%"></div>
      <div class="grid-results" style="grid-template-columns:repeat(2,1fr)">${skeleton(lang, t)}${skeleton(lang, t)}</div>
      <span class="tag">${c.skeletonTitle}</span></div>`)}
  </div>
</main>`, "components");
}
