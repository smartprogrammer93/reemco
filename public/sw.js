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
 * build (scripts/stamp-sw.mjs). A new deploy therefore ships new worker bytes.
 * The new worker does NOT call skipWaiting()/clients.claim(): it waits until no
 * open tab is using the old worker. Swapping a live worker tears down a page
 * that is still streaming through it (the response body is pumped inside the
 * worker, so the browser cancels it and React sees a truncated payload). Once
 * the old worker's tabs are closed the new worker activates and deletes every
 * older `rc-*` cache — including the design and brand art that used to stay in
 * the old cache forever, so updated art never reached returning visitors.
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
      .catch(() => undefined),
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
    })(),
  );
});

function isResultsPath(pathname) {
  return /^\/(ar\/)?(results|search|c\/)/.test(pathname);
}

/*
 * Copy a page into the offline caches. The caller must hold the event open
 * (`event.waitUntil`) for the whole promise, because `cache.put` reads the
 * body: without waitUntil the browser may stop the worker mid-write.
 *
 * Both clones are made synchronously, before the first await, so they are taken
 * before the browser starts reading the response that was handed back to the
 * page (a locked/consumed body cannot be cloned later).
 */
function keepPage(cacheKey, url, response) {
  if (!response || !response.ok) return Promise.resolve();
  const pageCopy = response.clone();
  const lastCopy = isResultsPath(new URL(url, self.location.origin).pathname)
    ? response.clone()
    : null;
  return (async () => {
    const pages = await caches.open(PAGES);
    await pages.put(cacheKey, pageCopy);
    await trimPages(pages);
    if (lastCopy) {
      const last = await caches.open(LAST);
      await last.put(LAST_RESULTS_KEY, lastCopy);
    }
  })();
}

async function trimPages(cache) {
  const keys = await cache.keys();
  if (keys.length <= MAX_PAGES) return;
  for (const key of keys.slice(0, keys.length - MAX_PAGES)) await cache.delete(key);
}

async function offlinePage(request, url) {
  const pages = await caches.open(PAGES);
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

async function pageFromNetwork(request, url, event) {
  let response;
  try {
    response = await fetch(request);
  } catch {
    return offlinePage(request, url);
  }
  try {
    // Hand the network response back at once. Awaiting the cache write here
    // would hold the page until the last byte: cache.put reads the whole body,
    // so `/results`, `/search` and `/c/` pages would not stream through the
    // worker at all. waitUntil keeps the worker alive while its own copy is
    // read, without delaying the shopper.
    event.waitUntil(keepPage(request, url.href, response).catch(() => undefined));
  } catch {
    // Cache bookkeeping must never turn a page that already loaded into an
    // error page.
  }
  return response;
}

async function assetFromCache(request, event) {
  const cache = await caches.open(SHELL);
  const cached = await cache.match(request);
  if (cached) return cached;
  let response;
  try {
    response = await fetch(request);
  } catch {
    return Response.error();
  }
  try {
    if (response && response.ok) {
      // Same rule as keepPage: the cache write reads the body, so it needs the
      // worker's lifetime rather than a fire-and-forget promise.
      event.waitUntil(cache.put(request, response.clone()).catch(() => undefined));
    }
  } catch {
    // Ignore a cache failure; the network response is still good.
  }
  return response;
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
        await keepPage(data.url, data.url, response);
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
    event.respondWith(pageFromNetwork(request, url, event));
    return;
  }
  if (
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/design/") ||
    url.pathname.startsWith("/icons/") ||
    url.pathname.startsWith("/brand/") ||
    url.pathname.startsWith("/fonts/")
  ) {
    event.respondWith(assetFromCache(request, event));
  }
});
