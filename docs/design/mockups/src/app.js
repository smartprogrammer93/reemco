import { T, langOf } from "./strings.js";
import { home, results, product, category, deals, components } from "./screens.js";
import { storesPage } from "./stores-page.js";
import { photosPage } from "./photos-page.js";

const screens = { home, results, product, category, deals, components, stores: (lang) => storesPage(lang), photos: (lang) => photosPage(lang) };
const params = new URLSearchParams(location.search);
const screen = params.get("screen") || "home";
const lang = langOf(params.get("lang"));
const t = T[lang];

document.documentElement.lang = lang;
document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
if (params.get("theme") === "dark") document.documentElement.classList.add("dark");
document.title = `Reemco · ${screen} · ${lang}`;

const build = screens[screen] || home;
document.getElementById("root").innerHTML = build(lang, t);

document.fonts.ready.then(() => {
  window.__ready = true;
  document.documentElement.dataset.ready = "1";
});
