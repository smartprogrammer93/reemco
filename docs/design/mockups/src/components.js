/* Component library implementations for the screen mockups. Each function maps
 * 1:1 to a component spec in docs/design/components.md. */

import { icon, money, esc, productArt, storeLogo, storeMark, categoryArt, stores } from "./assets.js";

const markSvg = `<svg viewBox="0 0 48 48" width="32" height="32" aria-hidden="true">
<rect width="48" height="48" rx="12" fill="#0E5C55"/>
<g transform="rotate(-12 24 24)"><path d="M17 9h14a6 6 0 0 1 6 6v18a6 6 0 0 1-6 6H22l-9-9V15a6 6 0 0 1 6-6z" fill="#FFFFFF"/><circle cx="24" cy="15.5" r="2.6" fill="#D97706"/></g>
<path d="M37.5 8.5l1.1 2.6 2.6 1.1-2.6 1.1-1.1 2.6-1.1-2.6-2.6-1.1 2.6-1.1z" fill="#D97706"/></svg>`;

export function header(lang, t) {
  return `<header class="topbar"><div class="wrap topbar-in">
    <a class="brand" href="#" aria-label="Reemco">${markSvg}<span class="word">reemco<small>${t.tagline}</small></span></a>
    <nav class="topnav" aria-label="Main">
      <a href="#">${t.nav.cats}</a><a href="#">${t.nav.deals}</a><a href="#">${t.nav.brands}</a>
    </nav>
    <div class="topsearch" role="search">${icon("search", 18)}<span>${t.searchPlaceholder}</span></div>
    <div class="top-actions">
      <span class="langpill">${icon("globe", 15)} ${t.langLabel}</span>
      <button class="iconbtn" aria-label="Search">${icon("search", 22)}</button>
      <button class="iconbtn" aria-label="Account">${icon("user", 22)}</button>
      <button class="iconbtn" aria-label="Menu">${icon("menu", 22)}</button>
    </div>
  </div></header>`;
}

export function freshness(t) {
  return `<div class="wrap"><div class="freshness"><span class="dot">●</span> ${t.freshness}</div></div>`;
}

export function footer(t) {
  const f = t.footer;
  const col = (title, links) => `<div><h4>${title}</h4>${links.map((l) => `<a href="#">${l}</a>`).join("")}</div>`;
  return `<footer class="footer"><div class="wrap">
    <div class="cols">
      <div><div class="brand" style="color:var(--sand-100)">${markSvg}<span class="word" style="color:var(--sand-100)">reemco</span></div>
        <p class="brandline">${f.blurb}</p></div>
      ${col(f.shop, f.shopLinks)}${col(f.company, f.companyLinks)}${col(f.help, f.helpLinks)}
    </div>
    <div class="legal"><span>${f.legal}</span><span>${f.note}</span></div>
  </div></footer>`;
}

export function priceTag(lang, now, was, off) {
  return `<div class="price"><span class="now numeric">${money(lang, now)}</span>
    ${was ? `<span class="was numeric">${money(lang, was)}</span>` : ""}
    ${off ? `<span class="badge badge-accent numeric">−${off} %</span>` : ""}</div>`;
}

export function storeBadge(slug, lang, opts = {}) {
  const s = stores.find((x) => x.slug === slug) || stores[0];
  const name = lang === "ar" ? s.nameAr : s.name;
  return `<span class="storebadge" style="display:inline-flex;align-items:center;gap:6px">
    <span style="width:${opts.size || 24}px;height:${opts.size || 24}px;border-radius:6px;background:var(--sand-100);display:grid;place-items:center;color:var(--sand-700)">${storeMark(slug, Math.round((opts.size || 24) * 0.66))}</span>
    <span style="font-size:${opts.font || 12}px;font-weight:600">${name}</span>
    ${opts.rating ? `<span style="font-size:10.5px;color:var(--subtle)">${icon("star", 11)} ${opts.rating}</span>` : ""}
  </span>`;
}

export function productCard(item, lang, t) {
  const [title, now, was, n, logos, badges, kind] = item;
  const off = Math.round((1 - now / was) * 100);
  const palettes = [["#43392E", "#1B1614"], ["#8C8A86", "#5E5C58"], ["#D6C7B4", "#A89680"], ["#2A2320", "#120F0D"]];
  const pal = palettes[[...title].reduce((s, ch) => s + ch.charCodeAt(0), 0) % palettes.length];
  return `<article class="pcard">
    <div class="media">${badges.includes("deal") ? `<span class="flag numeric">−${off} %</span>` : ""}
      <button class="heart" aria-label="Save">${icon("heart", 17)}</button>
      <img src="${productArt(kind, pal[0], pal[1])}" alt="${esc(title)}" loading="lazy">
    </div>
    <div class="body">
      <h3>${esc(title)}</h3>
      <span class="from">${t.from}</span>
      <span class="now numeric">${money(lang, now)}</span>
      <span class="stores">${t.atStores(n)}</span>
      <div class="logos">${logos.map((l) => `<span class="storemini" aria-label="${l}">${storeMark(l, 15)}</span>`).join("")}</div>
      <div class="badge-row">
        ${badges.includes("official") ? `<span class="badge badge-official">${icon("shield", 11)} ${lang === "ar" ? "وكيل رسمي" : "Official warranty"}</span>` : ""}
        <span class="badge badge-neutral">${icon("truck", 11)} ${lang === "ar" ? "توصيل اليوم" : "Delivery today"}</span>
      </div>
    </div>
  </article>`;
}

export function dealCard(item, lang, t) {
  const [title, brand, now, was, store, seen, kind, c1, c2] = item;
  const off = Math.round((1 - now / was) * 100);
  return `<article class="dealcard">
    <div class="media"><span class="flag numeric">−${off} %</span>
      <button class="heart" aria-label="Save">${icon("heart", 17)}</button>
      <img src="${productArt(kind, c1, c2)}" alt="${esc(title)}" loading="lazy">
    </div>
    <div class="body">
      <h3>${esc(title)}</h3>
      <div class="price"><span class="now numeric">${money(lang, now)}</span><span class="was numeric">${money(lang, was)}</span></div>
      <div class="meta">${storeBadge(store, lang, { size: 20, font: 11.5 })}</div>
      <div class="seen">${icon("check", 11)} ${t.seen} ${seen}</div>
    </div>
  </article>`;
}

export function categoryTile(cat, lang, t) {
  const [slug, label, count] = cat;
  return `<a class="cattile" href="#">
    <img src="data:image/svg+xml,${encodeURIComponent(categoryArt[slug])}" alt="" loading="lazy">
    <span class="label">${label}</span><span class="count numeric">${count}</span>
  </a>`;
}

export function chart(lang, t) {
  const vals = [469, 466, 468, 462, 459, 455, 460, 452, 448, 450, 444, 440, 446, 438, 435, 432, 436, 431, 430, 429.9];
  const W = 560, H = 234, x0 = 46, y0 = 16, x1 = 544, y1 = 190;
  const min = 410, max = 480;
  const pts = vals.map((v, i) => {
    const x = x0 + (i / (vals.length - 1)) * (x1 - x0);
    const y = y1 - ((v - min) / (max - min)) * (y1 - y0);
    return [x.toFixed(1), y.toFixed(1)];
  });
  const line = pts.map((p, i) => `${i ? "L" : "M"}${p[0]} ${p[1]}`).join(" ");
  const area = `${line} L${x1} ${y1} L${x0} ${y1} Z`;
  const labels = lang === "ar" ? ["يونيو", "يوليو", "أغسطس", "سبتمبر"] : ["Jun", "Jul", "Aug", "Sep"];
  return `<div class="chartcard">
    <div class="head"><h3>${t.chartTitle}</h3><div class="ranges">${t.chartRanges.map((r, i) => `<span class="${i === 1 ? "on" : ""}">${r}</span>`).join("")}</div></div>
    <svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${t.chartTitle}" direction="ltr" style="margin-block-start:8px;direction:ltr">
      <g stroke="var(--line)" stroke-width="1">
        <path d="M${x0} ${y0}V${y1}"/><path d="M${x0} ${y1}H${x1}"/>
        <path d="M${x0} 60H${x1}" stroke-dasharray="3 5"/><path d="M${x0} 125H${x1}" stroke-dasharray="3 5"/>
      </g>
      <path d="${area}" fill="#0E5C55" opacity=".10"/>
      <path d="${line}" fill="none" stroke="#0E5C55" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M${x0} 88H${x1}" stroke="#D97706" stroke-width="1.6" stroke-dasharray="6 5"/>
      <circle cx="${pts[pts.length - 1][0]}" cy="${pts[pts.length - 1][1]}" r="6" fill="#0E5C55" stroke="#fff" stroke-width="3"/>
      <g font-family="'IBM Plex Sans',sans-serif" font-size="11" fill="var(--subtle)">
        ${labels.map((l, i) => `<text x="${x0 + (i / 3) * (x1 - x0)}" y="226" text-anchor="${i === 0 ? "start" : i === 3 ? "end" : "middle"}">${l}</text>`).join("")}
        <text x="8" y="34">480</text><text x="8" y="128">445</text><text x="8" y="192">410</text>
      </g>
      <text x="${x1 - 4}" y="80" text-anchor="end" font-family="'IBM Plex Sans',sans-serif" font-size="11" fill="#96470A">${lang === "ar" ? "متوسط 90 يومًا" : "90-day average"}</text>
    </svg>
    <div class="guidance">${icon("spark", 20)}<div><strong>${t.guidanceTitle}</strong><p>${t.guidanceSub}</p></div></div>
  </div>`;
}

export function offerRow(o, i, lang, t, best) {
  const [slug, price, delivery, eta, warranty, pay, stock] = o;
  const s = stores.find((x) => x.slug === slug) || stores[0];
  const name = lang === "ar" ? s.nameAr : s.name;
  const total = price + delivery;
  return `<div class="offerrow ${best ? "best" : ""}">
    <div class="store">
      <span class="logo" style="width:96px;height:40px;background:transparent;color:var(--sand-700)">${storeLogo(slug)}</span>
      ${best ? `<span class="badge badge-deal">${t.bestBadge}</span>` : ""}
    </div>
    <div class="pricebox"><div class="total numeric"><bdi>${money(lang, total)}</bdi></div>
      <div class="detail"><bdi>${money(lang, price)}</bdi> + ${delivery === 0 ? (lang === "ar" ? "توصيل مجاني" : "free delivery") : (lang === "ar" ? `توصيل <bdi>${money(lang, delivery)}</bdi>` : `<bdi>${money(lang, delivery)}</bdi> delivery`)} · ${eta}</div></div>
    <div class="facts">
      <span class="badge ${warranty === "official" ? "badge-official" : warranty === "grey" ? "badge-warn" : "badge-neutral"}">${icon("shield", 11)} ${t.warranty[warranty]}</span>
      <span class="badge badge-neutral">${icon("card", 11)} ${pay}</span>
      <span class="badge ${stock === "low" ? "badge-warn" : "badge-deal"}">${stock === "low" ? t.lowStock : t.inStock}</span>
    </div>
    <div class="cta"><a class="btn btn-primary btn-sm" href="#">${t.go} ${icon("arrowRight", 15)}</a></div>
  </div>`;
}

export function variantPicker(lang, t) {
  return `<div class="variant-block"><div class="vlabel">${t.storage}<span>${lang === "ar" ? "اختر" : "Choose"}</span></div>
    <div class="variants">${t.storageOpts.map((s, i) => `<button class="variant ${i === 0 ? "active" : ""}">${s}</button>`).join("")}</div></div>
  <div class="variant-block"><div class="vlabel">${t.colour}<span>${lang === "ar" ? "برتقالي كوني" : "Cosmic Orange"}</span></div>
    <div class="swatches">${t.colours.map((c, i) => `<span class="swatch ${i === 0 ? "active" : ""}" style="background:${c}" role="button" aria-label="colour"></span>`).join("")}</div></div>`;
}

export function alertButton(lang, t) {
  return `<div class="alertcard">${icon("bell", 22)}<div class="txt"><strong>${t.alertTitle}</strong><p>${t.alertSub}</p></div>
    <a class="btn btn-accent btn-sm" href="#">${t.alertBtn}</a></div>`;
}

export function emptyState(lang, t) {
  return `<div class="empty"><img class="art" src="data:image/svg+xml,${encodeURIComponent(categoryArt.appliances)}" alt="">
    <h3>${t.emptyTitle}</h3><p>${t.emptyBody}</p><a class="btn btn-primary btn-sm" href="#">${t.emptyCta}</a></div>`;
}

export function skeleton(lang, t) {
  return `<div class="skel-card"><div class="m skel"></div><div class="b">
    <div class="skel skel-line" style="width:88%"></div><div class="skel skel-line" style="width:62%"></div>
    <div class="skel skel-line" style="width:44%;height:18px"></div>
    <div class="skel skel-line" style="width:72%"></div></div></div>`;
}

export function filterSheet(lang, t) {
  const rows = [
    [lang === "ar" ? "الفئة" : "Category", lang === "ar" ? "قلايات هوائية" : "Air fryers", true],
    [lang === "ar" ? "الماركة" : "Brand", lang === "ar" ? "فيليبس، نينجا" : "Philips, Ninja", true],
    [lang === "ar" ? "السعر" : "Price", lang === "ar" ? "أقل من 100 د.ك" : "Under KD 100", true],
    [lang === "ar" ? "المتجر" : "Store", lang === "ar" ? "إكسايت، يوريكا" : "Xcite, Eureka", false],
    [lang === "ar" ? "وكيل رسمي فقط" : "Official warranty only", "", false],
    [lang === "ar" ? "توصيل اليوم" : "Delivery today", "", false],
  ];
  return `<div class="sheet"><div class="grab"></div>
    <div style="display:flex;justify-content:space-between;align-items:center;margin-block-end:8px">
      <strong style="font-size:16px">${t.filterTitle}</strong><span class="link">${t.filterReset}</span></div>
    ${rows.map(([a, b, on]) => `<div class="opt ${on ? "on" : ""}"><span class="box">${on ? `<span style="color:#fff">${icon("check", 14)}</span>` : ""}</span><span>${a}</span>${b ? `<span style="margin-inline-start:auto;font-size:11.5px;color:var(--subtle)">${b}</span>` : ""}</div>`).join("")}
    <a class="btn btn-primary btn-block" style="margin-block-start:12px" href="#">${t.filterApply}</a></div>`;
}
