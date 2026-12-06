/* Shared mockup assets: icons, product art, retailer marks, formatting helpers.
 * All art is inline SVG so the mockup is self-contained and prints at any size. */

export const money = (lang, v) => lang === "ar"
  ? `${Number(v).toFixed(3)} د.ك`
  : `KD ${Number(v).toFixed(3)}`;

export const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function icon(name, size = 22) {
  const p = {
    search: '<circle cx="11" cy="11" r="7"/><path d="M16.5 16.5L21 21"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/>',
    heart: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>',
    chevronDown: '<path d="M6 9l6 6 6-6"/>',
    chevronRight: '<path d="M9 6l6 6-6 6"/>',
    arrowRight: '<path d="M4 12h15M13 6l6 6-6 6"/>',
    filter: '<path d="M3 6h18M7 12h10M10 18h4"/>',
    sort: '<path d="M7 4v16M3 8l4-4 4 4M17 20V4M13 16l4 4 4-4"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
    bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 3H4z"/><path d="M10 22a2 2 0 0 0 4 0"/>',
    shield: '<path d="M12 3l7 3v6c0 5-3.5 8-7 9-3.5-1-7-4-7-9V6z"/><path d="M9 12l2 2 4-4"/>',
    truck: '<path d="M3 7h11v9H3zM14 10h4l3 3v3h-7z"/><circle cx="7" cy="18" r="2"/><circle cx="18" cy="18" r="2"/>',
    check: '<path d="M4 12l5 5L20 6"/>',
    star: '<path d="M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6-5.4-3-5.4 3 1.2-6-4.5-4.2 6.1-.7z"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    store: '<path d="M4 10h16M5 10V6h14v4M6 10v10h12V10M10 20v-6h4v6"/>',
    card: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M3 10h18"/>',
    whatsapp: '<path d="M20 12a8 8 0 0 1-12 7l-4 1 1-4A8 8 0 1 1 20 12z"/><path d="M8 9c0 4 3 6 6 6"/>',
    lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
    spark: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/>',
    grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  }[name] || "";
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
}

/* ---------------------------------------------------------------- product art
 * Synthetic product illustrations, not retailer photos: they stand in for the
 * real image pipeline output at 4:3 / 1:1. */
const art = {};

art.phone = (c1, c2) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
<defs><linearGradient id="scr" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0F5F56"/><stop offset=".55" stop-color="#157A6E"/><stop offset="1" stop-color="#F59E0B"/></linearGradient>
<linearGradient id="body" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs>
<rect x="126" y="34" width="148" height="332" rx="34" fill="url(#body)"/>
<rect x="134" y="42" width="132" height="316" rx="26" fill="#1A1714"/>
<rect x="143" y="51" width="114" height="298" rx="18" fill="url(#scr)"/>
<path d="M143 190c40-52 86-62 114-38v88c-34-30-74-16-114 26z" fill="#FBFAF7" opacity=".14"/>
<rect x="160" y="58" width="80" height="74" rx="20" fill="#2A2621"/>
<circle cx="180" cy="78" r="13" fill="#0F1B19"/><circle cx="180" cy="78" r="7" fill="#1E3B38"/>
<circle cx="214" cy="78" r="13" fill="#0F1B19"/><circle cx="214" cy="78" r="7" fill="#1E3B38"/>
<circle cx="197" cy="112" r="11" fill="#0F1B19"/>
<circle cx="200" cy="336" r="4" fill="#fff" opacity=".55"/>
</svg>`;

art.laptop = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
<defs><linearGradient id="ls" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0F5F56"/><stop offset="1" stop-color="#1F9A8A"/></linearGradient>
<linearGradient id="lb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#E7E3DB"/><stop offset="1" stop-color="#A39B8E"/></linearGradient></defs>
<rect x="72" y="84" width="256" height="170" rx="14" fill="url(#lb)"/>
<rect x="84" y="96" width="232" height="146" rx="6" fill="url(#ls)"/>
<path d="M84 200c60-58 132-66 232-24v66H84z" fill="#FBFAF7" opacity=".12"/>
<rect x="40" y="254" width="320" height="22" rx="8" fill="url(#lb)"/>
<rect x="150" y="260" width="100" height="8" rx="4" fill="#8B7A66"/>
<rect x="40" y="276" width="320" height="10" rx="5" fill="#8B7A66"/>
</svg>`;

art.tv = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
<defs><linearGradient id="tv" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1A1714"/><stop offset=".5" stop-color="#2A2621"/><stop offset="1" stop-color="#433D35"/></linearGradient></defs>
<rect x="36" y="70" width="328" height="200" rx="12" fill="#100E0C"/>
<rect x="44" y="78" width="312" height="184" rx="6" fill="url(#tv)"/>
<path d="M44 200c72-64 150-72 312-18v80H44z" fill="#1F9A8A" opacity=".28"/>
<path d="M44 150c70-46 160-44 312 8v26c-120-44-210-40-312 12z" fill="#F59E0B" opacity=".22"/>
<rect x="180" y="270" width="40" height="26" fill="#2A2621"/>
<rect x="120" y="296" width="160" height="12" rx="6" fill="#2A2621"/>
<rect x="150" y="308" width="100" height="6" rx="3" fill="#100E0C"/>
</svg>`;

art.airfryer = (c1 = "#433D35", c2 = "#1A1714") => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
<defs><linearGradient id="af" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs>
<rect x="96" y="118" width="208" height="228" rx="34" fill="url(#af)"/>
<rect x="120" y="146" width="160" height="112" rx="18" fill="#2A2621"/>
<rect x="138" y="164" width="124" height="76" rx="10" fill="#100E0C"/>
<path d="M138 220c30-26 62-30 124-6v20H138z" fill="#F59E0B" opacity=".35"/>
<rect x="120" y="278" width="160" height="42" rx="14" fill="#0F0C0A"/>
<rect x="136" y="292" width="70" height="14" rx="7" fill="#1F9A8A"/>
<circle cx="248" cy="299" r="10" fill="#F59E0B"/>
<rect x="96" y="118" width="208" height="16" rx="8" fill="#5C554B"/>
<path d="M120 118c0-26 18-44 44-44h72c26 0 44 18 44 44" fill="none" stroke="#433D35" stroke-width="14"/>
</svg>`;

art.console = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
<defs><linearGradient id="ps" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#D3CDC2"/></linearGradient></defs>
<path d="M126 74h148c8 0 14 6 14 14v226c0 10-8 18-18 18H130c-10 0-18-8-18-18V88c0-8 6-14 14-14z" fill="url(#ps)"/>
<path d="M150 74h100v258H150z" fill="#1A1714"/>
<path d="M150 96h100v44H150z" fill="#2A2621"/>
<circle cx="200" cy="118" r="8" fill="#45C7B4" />
<rect x="162" y="200" width="76" height="6" rx="3" fill="#433D35"/>
<rect x="162" y="216" width="52" height="6" rx="3" fill="#433D35"/>
<path d="M126 74h148" stroke="#F5F2EC" stroke-width="6"/>
</svg>`;

art.vacuum = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
<defs><linearGradient id="vc" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1F9A8A"/><stop offset="1" stop-color="#0F5F56"/></linearGradient></defs>
<rect x="232" y="52" width="26" height="212" rx="13" fill="#433D35"/>
<rect x="238" y="46" width="14" height="36" rx="7" fill="#F59E0B"/>
<rect x="188" y="150" width="88" height="128" rx="30" fill="url(#vc)"/>
<circle cx="232" cy="186" r="20" fill="#0C4E47"/><circle cx="232" cy="186" r="9" fill="#DCEFEA"/>
<rect x="196" y="236" width="72" height="34" rx="12" fill="#0C4E47"/>
<path d="M232 278v42" stroke="#433D35" stroke-width="16" stroke-linecap="round"/>
<rect x="150" y="316" width="164" height="30" rx="15" fill="#2A2621"/>
<rect x="150" y="316" width="164" height="10" rx="5" fill="#433D35"/>
<circle cx="182" cy="346" r="8" fill="#1A1714"/><circle cx="282" cy="346" r="8" fill="#1A1714"/>
</svg>`;

art.washer = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
<defs><linearGradient id="wm" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#E7E3DB"/></linearGradient>
<linearGradient id="dr" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0F5F56"/><stop offset="1" stop-color="#157A6E"/></linearGradient></defs>
<rect x="104" y="52" width="192" height="296" rx="24" fill="url(#wm)"/>
<rect x="104" y="52" width="192" height="46" rx="24" fill="#F5F2EC"/>
<circle cx="266" cy="75" r="9" fill="#433D35"/>
<rect x="126" y="66" width="92" height="18" rx="9" fill="#D3CDC2"/>
<circle cx="200" cy="230" r="78" fill="#D3CDC2"/>
<circle cx="200" cy="230" r="66" fill="url(#dr)"/>
<circle cx="200" cy="230" r="52" fill="#0C4E47"/>
<path d="M160 210c18-22 46-26 78-6" stroke="#DCEFEA" stroke-width="8" fill="none" opacity=".5" stroke-linecap="round"/>
<circle cx="200" cy="230" r="8" fill="#F59E0B"/>
</svg>`;

art.headphones = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
<defs><linearGradient id="hp" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#433D35"/><stop offset="1" stop-color="#1A1714"/></linearGradient></defs>
<path d="M96 232v-40c0-62 46-108 104-108s104 46 104 108v40" fill="none" stroke="url(#hp)" stroke-width="28" stroke-linecap="round"/>
<rect x="72" y="206" width="52" height="112" rx="24" fill="url(#hp)"/>
<rect x="276" y="206" width="52" height="112" rx="24" fill="url(#hp)"/>
<rect x="80" y="222" width="36" height="80" rx="18" fill="#0C4E47"/>
<rect x="284" y="222" width="36" height="80" rx="18" fill="#0C4E47"/>
<circle cx="98" cy="262" r="6" fill="#F59E0B"/><circle cx="302" cy="262" r="6" fill="#F59E0B"/>
</svg>`;

art.watch = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
<defs><linearGradient id="ws" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0F5F56"/><stop offset="1" stop-color="#1F9A8A"/></linearGradient></defs>
<path d="M150 92h100l14 84H136z" fill="#433D35"/>
<path d="M136 224h128l-14 84H150z" fill="#433D35"/>
<rect x="128" y="118" width="144" height="164" rx="40" fill="#2A2621"/>
<rect x="138" y="128" width="124" height="144" rx="32" fill="url(#ws)"/>
<path d="M150 200c20-30 40-34 60-16 14 12 30 12 46-2" stroke="#FBFAF7" stroke-width="7" fill="none" opacity=".7" stroke-linecap="round"/>
<rect x="168" y="152" width="46" height="10" rx="5" fill="#FBFAF7" opacity=".55"/>
<circle cx="200" cy="256" r="10" fill="#F59E0B"/>
<rect x="276" y="176" width="10" height="30" rx="5" fill="#433D35"/>
</svg>`;

art.beauty = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
<defs><linearGradient id="bj" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FBFAF7"/><stop offset="1" stop-color="#E7E3DB"/></linearGradient></defs>
<rect x="118" y="206" width="92" height="128" rx="18" fill="url(#bj)"/>
<rect x="130" y="188" width="68" height="24" rx="8" fill="#D3CDC2"/>
<rect x="128" y="214" width="72" height="46" rx="10" fill="#0F5F56"/>
<text x="164" y="244" text-anchor="middle" font-family="'IBM Plex Sans',sans-serif" font-size="13" font-weight="600" fill="#fff">NIVEA</text>
<rect x="244" y="150" width="58" height="184" rx="18" fill="#F59E0B"/>
<rect x="252" y="128" width="42" height="26" rx="6" fill="#433D35"/>
<rect x="252" y="176" width="42" height="112" rx="8" fill="#FBFAF7"/>
<text x="273" y="206" text-anchor="middle" font-family="'IBM Plex Sans',sans-serif" font-size="9" font-weight="600" fill="#0F5F56">CREAM</text>
</svg>`;

art.tablet = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
<defs><linearGradient id="tb" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#D3CDC2"/><stop offset="1" stop-color="#A39B8E"/></linearGradient>
<linearGradient id="ts" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#157A6E"/><stop offset="1" stop-color="#0C4E47"/></linearGradient></defs>
<rect x="80" y="60" width="240" height="288" rx="22" fill="url(#tb)"/>
<rect x="90" y="70" width="220" height="268" rx="12" fill="url(#ts)"/>
<path d="M90 250c60-46 140-52 220-14v102H90z" fill="#FBFAF7" opacity=".12"/>
<circle cx="200" cy="352" r="4" fill="#fff" opacity=".6"/>
</svg>`;

art.grocery = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
<defs><linearGradient id="gr" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#F59E0B"/><stop offset="1" stop-color="#8A4308"/></linearGradient></defs>
<path d="M104 176h192l-22 138H126z" fill="#433D35"/>
<path d="M104 176h192l-6 38H110z" fill="#2A2621"/>
<path d="M148 176c0-38 22-62 52-62s52 24 52 62" fill="none" stroke="#433D35" stroke-width="12"/>
<rect x="150" y="206" width="40" height="76" rx="10" fill="url(#gr)"/>
<circle cx="248" cy="238" r="30" fill="#0F5F56"/>
<path d="M248 208v-14" stroke="#433D35" stroke-width="6" stroke-linecap="round"/>
<rect x="212" y="272" width="72" height="30" rx="10" fill="#FBFAF7"/>
</svg>`;

art.camera = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
<defs><linearGradient id="cb" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#433D35"/><stop offset="1" stop-color="#1A1714"/></linearGradient></defs>
<rect x="96" y="128" width="208" height="148" rx="20" fill="url(#cb)"/>
<rect x="150" y="104" width="72" height="30" rx="8" fill="#2A2621"/>
<circle cx="200" cy="204" r="58" fill="#100E0C"/><circle cx="200" cy="204" r="42" fill="#0F5F56"/><circle cx="200" cy="204" r="24" fill="#062A26"/>
<circle cx="214" cy="190" r="8" fill="#fff" opacity=".7"/>
<rect x="270" y="146" width="22" height="14" rx="4" fill="#F59E0B"/>
</svg>`;

const artCache = new Map();
export function productArt(kind, c1 = "#B9B3AC", c2 = "#8E8882") {
  const key = `${kind}|${c1}|${c2}`;
  if (artCache.has(key)) return artCache.get(key);
  const fn = art[kind];
  const svg = typeof fn === "function" ? fn(c1, c2) : fn || art.phone(c1, c2);
  const uri = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  artCache.set(key, uri);
  return uri;
}

/* ------------------------------------------------------------- retailer marks
 * Neutral ink wordmark tiles. Official brand SVGs drop into the same 132×36 box
 * with no layout change (see brand.md §6). */
const logos = {
  xcite: `<svg xmlns="http://www.w3.org/2000/svg" width="132" height="36" viewBox="0 0 132 36" role="img" aria-label="Xcite"><g fill="currentColor"><path d="M2 6h10l8 10 8-10h10L26 22l12 12H28l-8-9-8 9H2l12-12z"/></g><text x="40" y="25" font-family="'IBM Plex Sans',sans-serif" font-size="19" font-weight="600" letter-spacing="-0.3" fill="currentColor">xcite</text></svg>`,
  eureka: `<svg xmlns="http://www.w3.org/2000/svg" width="132" height="36" viewBox="0 0 132 36" role="img" aria-label="Eureka"><g fill="none" stroke="currentColor" stroke-width="4"><circle cx="15" cy="18" r="12"/><path d="M9 18h12M15 12v12" stroke-linecap="round"/></g><text x="34" y="25" font-family="'IBM Plex Sans',sans-serif" font-size="18" font-weight="600" letter-spacing="-0.3" fill="currentColor">eureka</text></svg>`,
  jarir: `<svg xmlns="http://www.w3.org/2000/svg" width="132" height="36" viewBox="0 0 132 36" role="img" aria-label="Jarir"><path d="M4 4h16v28l-8-6-8 6z" fill="none" stroke="currentColor" stroke-width="4" stroke-linejoin="round"/><text x="30" y="25" font-family="'IBM Plex Sans',sans-serif" font-size="19" font-weight="600" letter-spacing="-0.3" fill="currentColor">jarir</text></svg>`,
  sultan: `<svg xmlns="http://www.w3.org/2000/svg" width="132" height="36" viewBox="0 0 132 36" role="img" aria-label="Sultan Center"><path d="M3 16l6-11 5 8 5-8 5 8 5-8 5 11z" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linejoin="round"/><text x="42" y="20" font-family="'IBM Plex Sans',sans-serif" font-size="15" font-weight="600" letter-spacing="-0.3" fill="currentColor">Sultan</text><text x="42" y="33" font-family="'IBM Plex Sans',sans-serif" font-size="10" font-weight="500" fill="currentColor">Center</text></svg>`,
  best: `<svg xmlns="http://www.w3.org/2000/svg" width="132" height="36" viewBox="0 0 132 36" role="img" aria-label="Best Al-Yousifi"><rect x="3" y="4" width="26" height="28" rx="7" fill="none" stroke="currentColor" stroke-width="4"/><path d="M11 10h7a4 4 0 0 1 0 8h-7zM11 18h8a4 4 0 0 1 0 8h-8z" fill="currentColor"/><text x="37" y="25" font-family="'IBM Plex Sans',sans-serif" font-size="19" font-weight="600" letter-spacing="-0.3" fill="currentColor">Best</text></svg>`,
  lulu: `<svg xmlns="http://www.w3.org/2000/svg" width="132" height="36" viewBox="0 0 132 36" role="img" aria-label="Lulu"><path d="M8 28c-2-12 4-22 16-24 2 12-4 22-16 24z" fill="none" stroke="currentColor" stroke-width="3.5"/><path d="M8 28C12 20 18 14 24 4" stroke="currentColor" stroke-width="3.5"/><text x="34" y="25" font-family="'IBM Plex Sans',sans-serif" font-size="19" font-weight="600" letter-spacing="-0.3" fill="currentColor">Lulu</text></svg>`,
  blink: `<svg xmlns="http://www.w3.org/2000/svg" width="132" height="36" viewBox="0 0 132 36" role="img" aria-label="Blink"><path d="M18 2l-9 17h7l-4 15 12-19h-7z" fill="currentColor"/><text x="34" y="25" font-family="'IBM Plex Sans',sans-serif" font-size="19" font-weight="600" letter-spacing="-0.3" fill="currentColor">Blink</text></svg>`,
  alpha: `<svg xmlns="http://www.w3.org/2000/svg" width="132" height="36" viewBox="0 0 132 36" role="img" aria-label="Alpha Store"><path d="M16 4l13 28h-8l-5-11-5 11H3z" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linejoin="round"/><text x="36" y="25" font-family="'IBM Plex Sans',sans-serif" font-size="16" font-weight="600" letter-spacing="-0.3" fill="currentColor">Alpha Store</text></svg>`,
  noon: `<svg xmlns="http://www.w3.org/2000/svg" width="132" height="36" viewBox="0 0 132 36" role="img" aria-label="noon"><g fill="currentColor"><circle cx="8" cy="18" r="4"/><circle cx="20" cy="18" r="4"/></g><text x="32" y="25" font-family="'IBM Plex Sans',sans-serif" font-size="20" font-weight="600" letter-spacing="-0.3" fill="currentColor">noon</text></svg>`,
};
export function storeLogo(slug) {
  return logos[slug] || logos.xcite;
}
export const stores = [
  { slug: "xcite", name: "Xcite", nameAr: "إكسايت" },
  { slug: "eureka", name: "Eureka", nameAr: "يوريكا" },
  { slug: "jarir", name: "Jarir", nameAr: "جرير" },
  { slug: "sultan", name: "Sultan Center", nameAr: "مركز سلطان" },
  { slug: "best", name: "Best", nameAr: "الأيوسفي" },
  { slug: "lulu", name: "Lulu", nameAr: "لولو" },
  { slug: "blink", name: "Blink", nameAr: "بلينك" },
  { slug: "alpha", name: "Alpha Store", nameAr: "ألفا ستور" },
  { slug: "noon", name: "noon", nameAr: "نون" },
];

/* Category illustrations are real committed assets; the mockup inlines them so
 * they render in every screenshot. */
export const categoryArt = {
  phones: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 480"><rect width="480" height="480" rx="96" fill="#EFF7F5"/><rect x="168" y="96" width="144" height="288" rx="30" fill="none" stroke="#0F5F56" stroke-width="14"/><rect x="186" y="118" width="108" height="232" rx="18" fill="none" stroke="#0F5F56" stroke-width="14"/><rect x="196" y="132" width="52" height="46" rx="12" fill="none" stroke="#F59E0B" stroke-width="14"/><circle cx="266" cy="150" r="9" fill="#F59E0B"/><path d="M228 366h24" stroke="#F59E0B" stroke-width="14" stroke-linecap="round"/></svg>`,
  laptops: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 480"><rect width="480" height="480" rx="96" fill="#EFF7F5"/><rect x="120" y="118" width="240" height="160" rx="16" fill="none" stroke="#0F5F56" stroke-width="14"/><rect x="140" y="138" width="200" height="120" rx="8" fill="none" stroke="#F59E0B" stroke-width="14"/><path d="M92 306h296l26 44H66z" fill="none" stroke="#0F5F56" stroke-width="14" stroke-linejoin="round"/><path d="M196 328h88" stroke="#F59E0B" stroke-width="14" stroke-linecap="round"/></svg>`,
  tv: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 480"><rect width="480" height="480" rx="96" fill="#EFF7F5"/><rect x="92" y="104" width="296" height="196" rx="20" fill="none" stroke="#0F5F56" stroke-width="14"/><rect x="112" y="124" width="256" height="156" rx="10" fill="none" stroke="#F59E0B" stroke-width="14"/><path d="M240 300v42M176 360h128" stroke="#0F5F56" stroke-width="14" stroke-linecap="round"/><path d="M212 178l56 32-56 32z" fill="#F59E0B"/></svg>`,
  gaming: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 480"><rect width="480" height="480" rx="96" fill="#EFF7F5"/><path d="M132 236c-16-48 8-84 56-84h104c48 0 72 36 56 84l-14 44c-8 24-32 34-52 20l-22-16h-80l-22 16c-20 14-44 4-52-20z" fill="none" stroke="#0F5F56" stroke-width="14" stroke-linejoin="round"/><circle cx="188" cy="238" r="16" fill="none" stroke="#F59E0B" stroke-width="14"/><circle cx="292" cy="238" r="16" fill="none" stroke="#F59E0B" stroke-width="14"/><path d="M166 238h44M188 216v44M270 232l16 12M286 232l-16 12" stroke="#F59E0B" stroke-width="14" stroke-linecap="round"/></svg>`,
  appliances: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 480"><rect width="480" height="480" rx="96" fill="#EFF7F5"/><rect x="136" y="88" width="208" height="304" rx="28" fill="none" stroke="#0F5F56" stroke-width="14"/><circle cx="240" cy="248" r="68" fill="none" stroke="#0F5F56" stroke-width="14"/><circle cx="240" cy="248" r="34" fill="none" stroke="#F59E0B" stroke-width="14"/><path d="M172 132h136M172 164h56" stroke="#F59E0B" stroke-width="14" stroke-linecap="round"/></svg>`,
  beauty: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 480"><rect width="480" height="480" rx="96" fill="#EFF7F5"/><rect x="150" y="196" width="76" height="196" rx="18" fill="none" stroke="#0F5F56" stroke-width="14"/><rect x="166" y="146" width="44" height="50" rx="10" fill="none" stroke="#F59E0B" stroke-width="14"/><path d="M188 146v-34" stroke="#F59E0B" stroke-width="14" stroke-linecap="round"/><rect x="278" y="250" width="96" height="142" rx="22" fill="none" stroke="#0F5F56" stroke-width="14"/><rect x="294" y="206" width="64" height="44" rx="12" fill="none" stroke="#F59E0B" stroke-width="14"/><path d="M326 206v-26" stroke="#F59E0B" stroke-width="14" stroke-linecap="round"/></svg>`,
  home: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 480"><rect width="480" height="480" rx="96" fill="#EFF7F5"/><path d="M96 292v-88c0-26 20-44 46-44h20v132" fill="none" stroke="#0F5F56" stroke-width="14" stroke-linejoin="round"/><path d="M162 292v-72h132v72" fill="none" stroke="#0F5F56" stroke-width="14" stroke-linejoin="round"/><path d="M294 292v-100c0-26 20-44 46-44h20v144" fill="none" stroke="#0F5F56" stroke-width="14" stroke-linejoin="round"/><path d="M76 292h328v40H76z" fill="none" stroke="#0F5F56" stroke-width="14" stroke-linejoin="round"/><path d="M206 220h44M120 320v44M300 320v44" stroke="#F59E0B" stroke-width="14" stroke-linecap="round"/></svg>`,
  grocery: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 480"><rect width="480" height="480" rx="96" fill="#EFF7F5"/><path d="M112 210h256l-30 158H142z" fill="none" stroke="#0F5F56" stroke-width="14" stroke-linejoin="round"/><path d="M150 210c0-42 28-70 62-70M250 210c0-42 28-70 62-70" fill="none" stroke="#F59E0B" stroke-width="14" stroke-linecap="round"/><rect x="180" y="240" width="44" height="84" rx="10" fill="none" stroke="#F59E0B" stroke-width="14"/><circle cx="286" cy="286" r="34" fill="none" stroke="#F59E0B" stroke-width="14"/><path d="M286 252v-16" stroke="#F59E0B" stroke-width="14" stroke-linecap="round"/></svg>`,
  audio: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 480"><rect width="480" height="480" rx="96" fill="#EFF7F5"/><path d="M120 282v-46c0-66 54-118 120-118s120 52 120 118v46" fill="none" stroke="#0F5F56" stroke-width="14" stroke-linecap="round"/><rect x="92" y="252" width="56" height="112" rx="24" fill="none" stroke="#0F5F56" stroke-width="14"/><rect x="332" y="252" width="56" height="112" rx="24" fill="none" stroke="#0F5F56" stroke-width="14"/><path d="M148 292c34-14 64-14 92 0" stroke="#F59E0B" stroke-width="14" stroke-linecap="round"/></svg>`,
  watches: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 480"><rect width="480" height="480" rx="96" fill="#EFF7F5"/><rect x="168" y="152" width="144" height="176" rx="40" fill="none" stroke="#0F5F56" stroke-width="14"/><path d="M192 152l12-64h72l12 64M192 328l12 64h72l12-64" fill="none" stroke="#F59E0B" stroke-width="14" stroke-linejoin="round"/><path d="M240 210v42l28 18" fill="none" stroke="#F59E0B" stroke-width="14" stroke-linecap="round" stroke-linejoin="round"/><circle cx="240" cy="240" r="54" fill="none" stroke="#0F5F56" stroke-width="14"/></svg>`,
};

/* Mark-only crops for 20–24 px avatars (ProductCard top-store row, StoreBadge
 * compact form). Official logos can replace these without a layout change. */
export function storeMark(slug, size = 20) {
  const p = {
    xcite: '<path d="M3 5h4.4l4.6 5.6L16.6 5H21l-6.6 7L21 19h-4.4L12 13.4 7.4 19H3l6.6-7z"/>',
    eureka: '<g fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="8"/><path d="M8 12h8M12 8v8"/></g>',
    jarir: '<path d="M5 4h14v17l-7-5-7 5z" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/>',
    sultan: '<path d="M2 12l3.5-7L9 10l3-6 3 6 3.5-5 3.5 7z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
    best: '<rect x="3.5" y="3.5" width="17" height="17" rx="5" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M8 7h4a2.4 2.4 0 0 1 0 4.8H8zM8 11.8h4.6a2.4 2.4 0 0 1 0 4.8H8z" fill="currentColor"/>',
    lulu: '<path d="M6 20c-1.4-8 3-14 11-15 1 8-3 14-11 15z" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M6 20c2.6-5 6-9 9-13" stroke="currentColor" stroke-width="2.2"/>',
    blink: '<path d="M13 2L5 14h5l-2 8 9-12h-5z" fill="currentColor"/>',
    alpha: '<path d="M12 2l9 20h-5.5l-3.5-8-3.5 8H3z" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/>',
    noon: '<g fill="currentColor"><circle cx="7" cy="12" r="2.6"/><circle cx="17" cy="12" r="2.6"/></g>',
  }[slug] || '';
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true">${p}</svg>`;
}
