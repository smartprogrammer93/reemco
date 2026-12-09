/*
 * Reemco service worker — the installable PWA with the last results you opened
 * still readable offline (plan §5.4: "PWA: installable, offline last results").
 *
 * Deliberately narrow:
 *  - navigations are network-first, and a successful page is kept so the
 *    shopper can reopen it without a connection;
 *  - the most recent results/search page is kept separately as the offline
 *    fallback, because that is the screen "offline last results" names;
 *  - same-origin static assets are cache-first (they are content-hashed, except
 *    the design/brand/icons/fonts art, which this versioning refreshes);
 *  - `/api/*` is never cached. A price is a live fact, and a cached API answer
 *    would let a stale figure outlive its 48 h window.
 *
 * The cache name is the deployed build sha, stamped into this file by the image
 * build (scripts/stamp-sw.mjs). A new deploy therefore ships new worker bytes,
 * the browser installs the new worker and `activate` deletes every older
 * `rc-*` cache — including the design and brand art that used to stay in the
 * old cache forever, so updated art never reached returning visitors.
 */
const VERSION = "__REEMCO_BUILD_SHA__";
const SHELL = `rc-shell-${VERSION}`;
const PAGES = `rc-pages-${VERSION}`;
const LAST = `rc-last-${VERSION}`;
const MAX_PAGES = 12;
const LAST_RESULTS_KEY = "/__last-results";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((cache) => cache.addAll(["/offline", "/ar/offline"]))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const current = new Set([SHELL, PAGES, LAST]);
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((key) => key.startsWith("rc-") && !current.has(key)).map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

function isResultsPath(pathname) {
  return /^\/(ar\/)?(results|search|c\/)/.test(pathname);
}

async function keepPage(url, response) {
  if (!response || !response.ok) return;
  const pages = await caches.open(PAGES);
  await pages.put(url, response.clone());
  await trimPages(pages);
  if (isResultsPath(new URL(url, self.location.origin).pathname)) {
    const last = await caches.open(LAST);
    await last.put(LAST_RESULTS_KEY, response.clone());
  }
}

async function trimPages(cache) {
  const keys = await cache.keys();
  if (keys.length <= MAX_PAGES) return;
  for (const key of keys.slice(0, keys.length - MAX_PAGES)) await cache.delete(key);
}

async function pageFromNetwork(request, url) {
  const pages = await caches.open(PAGES);
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      pages.put(request, response.clone()).then(() => trimPages(pages)).catch(() => undefined);
      if (isResultsPath(url.pathname)) {
        const last = await caches.open(LAST);
        await last.put(LAST_RESULTS_KEY, response.clone());
      }
    }
    return response;
  } catch {
    const cached = (await pages.match(request)) || (await pages.match(request, { ignoreSearch: true }));
    if (cached) return cached;
    if (isResultsPath(url.pathname)) {
      const last = await caches.open(LAST);
      const lastHit = await last.match(LAST_RESULTS_KEY);
      if (lastHit) return lastHit;
    }
    const shell = await caches.open(SHELL);
    const offlineUrl = url.pathname.startsWith("/ar/") ? "/ar/offline" : "/offline";
    return (
      (await shell.match(offlineUrl)) ||
      (await shell.match("/offline")) ||
      new Response(
        "<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Reemco</title></head><body style=\"font-family:system-ui;padding:24px\"><h1>You’re offline</h1><p>The last results you opened are still here.</p><p><a href=\"/\">Go to home</a></p></body></html>",
        { headers: { "Content-Type": "text/html; charset=utf-8" } },
      )
    );
  }
}

async function assetFromCache(request) {
  const cache = await caches.open(SHELL);
  const cached = await cache.match(request);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    if (response && response.ok) cache.put(request, response.clone()).catch(() => undefined);
    return response;
  } catch {
    return Response.error();
  }
}

/*
 * The first visit happens before the worker controls the page, so its own
 * navigation is never seen by the fetch handler. The page asks for that one
 * document to be kept once the worker is active, which is what makes "the last
 * results you opened" true on the very first results page of a visit.
 */
self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || data.type !== "prime" || typeof data.url !== "string") return;
  event.waitUntil(
    (async () => {
      // A controlled navigation was already kept by the fetch handler; only the
      // uncontrolled first visit of a session needs this extra request.
      const pages = await caches.open(PAGES);
      if (await pages.match(data.url)) return;
      try {
        const response = await fetch(data.url, { credentials: "same-origin" });
        await keepPage(data.url, response);
      } catch {
        // Offline already: nothing to prime.
      }
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Live prices: never served from a cache.
  if (url.pathname.startsWith("/api/")) return;
  if (request.mode === "navigate") {
    event.respondWith(pageFromNetwork(request, url));
    return;
  }
  if (
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/design/") ||
    url.pathname.startsWith("/icons/") ||
    url.pathname.startsWith("/brand/") ||
    url.pathname.startsWith("/fonts/")
  ) {
    event.respondWith(assetFromCache(request));
  }
});
