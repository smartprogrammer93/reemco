"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { formatInt } from "@/components/ds/format";

/**
 * The one append-only pager behind the results, category and Deals grids.
 *
 * It fetches exactly one batch at a time from the surface's catalog read
 * (never a retailer), appends it to the list already on screen, and stops when
 * the catalog says there is no more. After four automatic loads it stops
 * auto-loading so the footer stays reachable; the plain anchor the server
 * rendered then becomes the manual control (and it appends in place too).
 *
 * The URL is updated with `history.replaceState` to `?page=N` ("loaded
 * through N"), so opening a product and pressing Back reproduces the same
 * loaded list from the server, and the shopper's resting scroll position is
 * put back once those batches have painted. No clock, no locale formatting
 * and no random value is read during render, so hydration cannot disagree
 * with the server.
 *
 * A list's identity is its base address — everything in the URL except
 * `page` (query, sort, filters, category). A sort or filter control navigates
 * with `router.push`, which keeps this component mounted, so the server's new
 * first batch arrives as changed props rather than a new mount. When that
 * identity changes the pager adopts the new server batch (items, total,
 * loaded-through, auto-load budget, endpoint), aborts the batch still in
 * flight for the old list so it can never append to the new one, and puts the
 * shopper at the top of the new list — the same place a fresh load of the
 * address starts. The Back-restore effect stays mount-only, so returning from
 * a product page still restores the shopper's place.
 */

export const MAX_AUTO_LOADS = 4;

/**
 * The Back-restore contract: the place the shopper last rested, keyed by the
 * address they were reading. Scrolling is written once it settles, so a tap
 * that happens to scroll a card under the pointer (Playwright's
 * scrollIntoView, a focused link) does not replace the place the shopper was
 * actually at.
 */
const SCROLL_KEY_PREFIX = "rc-scroll:";
const SCROLL_SETTLE_MS = 400;
/** A product tap scrolls the card into view just before leaving; that scroll
 *  is not the place the shopper was reading, so it is ignored for this long. */
const LEAVE_GUARD_MS = 1500;
/** A wheel/touch/key scroll within this window is the shopper's own, so a tap
 *  may flush it instead of keeping the previous resting offset. */
const USER_SCROLL_WINDOW_MS = 600;
/** Bounded retry window while the restored batches paint enough height. It
 *  covers the client-side Back case, where the router's cached tree mounts
 *  with the first batch and the pager rebuilds pages 2..N over the network. */
const RESTORE_DELAYS_MS = [0, 120, 400, 900, 1600, 2400, 3500, 5000, 7000, 9000];
const RESTORE_RELEASE_MS = 20000;
/** Bounded retries for a rebuild batch: one failed fetch on a busy box must
 *  not strand the shopper at the router's cached first batch. */
const REBUILD_ATTEMPTS = 4;
const REBUILD_BACKOFF_MS = [250, 700, 1600];

/** The page the address asks for. Read in an effect, never during render. */
function pageFromLocation(): number {
  const raw = new URLSearchParams(window.location.search).get("page");
  const page = Number(raw);
  return Number.isInteger(page) && page > 0 ? page : 1;
}

function scrollKey(): string {
  return `${SCROLL_KEY_PREFIX}${window.location.pathname}${window.location.search}`;
}

/** Read the saved offset for this address. The key is kept (not consumed) so
 *  a router remount during the rebuild still finds it: a mount that unmounts
 *  before its restore succeeds writes the current address's key on the way
 *  out, which may no longer be the `?page=N` address that was saved. */
function readSavedScroll(): number | null {
  try {
    const raw = window.sessionStorage.getItem(scrollKey());
    if (raw === null) return null;
    const y = Number(raw);
    return Number.isFinite(y) && y > 0 ? y : null;
  } catch {
    return null;
  }
}

function writeScroll(y: number): void {
  try {
    window.sessionStorage.setItem(scrollKey(), String(Math.round(y)));
  } catch {
    // Storage can be unavailable (private mode); the server list still
    // reproduces, only the scroll offset is lost.
  }
}

/** Save the offset for an address other than the current one. The server
 *  fallback navigates to the saved `?page=N` address, and the rebuild has
 *  already moved the current address to the last batch it reached. */
function writeScrollForHref(href: string, y: number): void {
  try {
    const url = new URL(href, "http://localhost");
    window.sessionStorage.setItem(
      `${SCROLL_KEY_PREFIX}${url.pathname}${url.search}`,
      String(Math.round(y)),
    );
  } catch {
    // Same fallback as writeScroll: the list still reproduces, the offset
    // is the only thing lost.
  }
}

function scrollableHeight(): number {
  return Math.max(
    document.documentElement.scrollHeight,
    document.body.scrollHeight,
  ) - window.innerHeight;
}

export type InfiniteBatches<T> = {
  items: T[];
  loading: boolean;
  failed: boolean;
  hasMore: boolean;
  total: number;
  /** Four automatic loads done (or a fetch failed): auto-load stops. */
  manualOnly: boolean;
  /** Polite announcement text for the aria-live region. */
  announcement: string;
  sentinelRef: RefObject<HTMLDivElement | null>;
  /** The server-rendered fallback anchor's current href (`?page=N+1`). */
  nextHref: string;
  loadMore: () => void;
};

type Options<T> = {
  initialItems: T[];
  initialPage: number;
  initialTotal: number;
  initialHasMore: boolean;
  endpoint: string;
  baseHref: string;
  locale: "en" | "ar";
  idOf: (item: T) => string;
};

type BatchPayload<T> = {
  items: T[];
  loadedThrough: number;
  hasMore: boolean;
  total: number;
};

function loadedMessage(locale: "en" | "ar", count: number): string {
  return locale === "ar"
    ? `تم تحميل ${formatInt(count)} منتجًا إضافيًا`
    : `${formatInt(count)} more products loaded`;
}

/** Deterministic on the server too: the origin is only a parser anchor, and
 *  the returned value is always a same-origin path. */
function pageHref(baseHref: string, page: number): string {
  const url = new URL(baseHref, "http://localhost");
  url.searchParams.set("page", String(page));
  return `${url.pathname}${url.search}`;
}

/** Layout timing on the client, plain effect during the server render (which
 *  has no layout to read and would warn about `useLayoutEffect`). */
const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

export function useInfiniteBatches<T>(options: Options<T>): InfiniteBatches<T> {
  const {
    initialItems,
    initialPage,
    initialTotal,
    initialHasMore,
    endpoint,
    baseHref,
    locale,
    idOf,
  } = options;
  const [items, setItems] = useState<T[]>(initialItems);
  const [total, setTotal] = useState(initialTotal);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [hasMore, setHasMore] = useState(initialHasMore);
  const [autoLoads, setAutoLoads] = useState(0);
  const [loadedThrough, setLoadedThrough] = useState(initialPage);
  const [announcement, setAnnouncement] = useState("");
  const [rebuilding, setRebuilding] = useState(false);
  // The identity the current state belongs to: the base address without
  // `page`. Kept in state so a changed identity can reset the list during
  // render (React's "adjust state when a prop changes" pattern), which keeps
  // the old sort/filter batch from ever painting against the new address.
  const [activeBase, setActiveBase] = useState(baseHref);

  const loadingRef = useRef(false);
  const loadingPromiseRef = useRef<Promise<void> | null>(null);
  const loadedThroughRef = useRef(initialPage);
  const hasMoreRef = useRef(initialHasMore);
  const autoLoadsRef = useRef(0);
  const idOfRef = useRef(idOf);
  const endpointRef = useRef(endpoint);
  const baseHrefRef = useRef(baseHref);
  const localeRef = useRef(locale);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const settledScrollRef = useRef(0);
  /** The offset read from the saved place, kept for a server re-request when
   *  the cached tree's batches cannot be rebuilt over the network. */
  const savedScrollRef = useRef<number | null>(null);
  /** True while the pager is rebuilding the cached tree's missing batches.
   *  The scroll restore must not give up (or stop early) until it finishes:
   *  a slow rebuild is exactly when the shopper needs the place back. */
  const rebuildingRef = useRef(false);
  /** True while a saved offset is being restored. Scrolls the browser or the
   *  rebuild makes during that window (the cached tree's short-page clamp)
   *  are not the shopper's resting place and must not overwrite the saved
   *  offset; a real gesture stops the restore and re-enables the settle. */
  const restorePendingRef = useRef(false);
  /** Bumped on every identity reset: a batch started under an older number
   *  must not touch state, the address or the loading flag. */
  const generationRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const aliveRef = useRef(true);

  // Reset the rendered list during render (React's "adjust state when a prop
  // changes" pattern), so the old sort/filter batch never paints against the
  // new address. Refs are the async path's memory, not render input, so they
  // are reset in the layout effect below instead.
  if (activeBase !== baseHref) {
    setActiveBase(baseHref);
    setItems(initialItems);
    setTotal(initialTotal);
    setLoading(false);
    setFailed(false);
    setHasMore(initialHasMore);
    setAutoLoads(0);
    setLoadedThrough(initialPage);
    setAnnouncement("");
    setRebuilding(false);
  }

  // Leaving the grid (a different route) must not let a late batch touch a
  // list that is no longer mounted, or rewrite an address it no longer owns.
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  // Keep the async path's memory on the current identity. On a changed
  // identity the new list owns the screen: drop the old batch bookkeeping,
  // abort its in-flight fetch so it can never append or rewrite the address,
  // and start where a fresh load of the new address starts — at the top.
  // Layout timing, so the old list's deep scroll offset never paints against
  // the shorter new list; on mount nothing is reset, which leaves the
  // Back-restore path (below) free to put the shopper back where they were.
  const previousBaseRef = useRef(baseHref);
  useIsomorphicLayoutEffect(() => {
    idOfRef.current = idOf;
    endpointRef.current = endpoint;
    baseHrefRef.current = baseHref;
    localeRef.current = locale;
    const changed = previousBaseRef.current !== baseHref;
    previousBaseRef.current = baseHref;
    if (!changed) return;
    generationRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    loadingRef.current = false;
    loadingPromiseRef.current = null;
    loadedThroughRef.current = initialPage;
    hasMoreRef.current = initialHasMore;
    autoLoadsRef.current = 0;
    window.scrollTo(0, 0);
    settledScrollRef.current = 0;
  }, [baseHref, endpoint, idOf, locale, initialPage, initialHasMore]);

  const manualOnly = autoLoads >= MAX_AUTO_LOADS || failed;

  const loadMore = useCallback(async (countAutoLoad = true, writeAddress = true): Promise<void> => {
    if (loadingRef.current) {
      await loadingPromiseRef.current;
      return;
    }
    if (!hasMoreRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    setFailed(false);
    const generation = generationRef.current;
    const controller = new AbortController();
    abortRef.current = controller;
    const next = loadedThroughRef.current + 1;
    const run = (async () => {
      try {
        const url = new URL(endpointRef.current, window.location.origin);
        url.searchParams.set("page", String(next));
        const response = await fetch(url.toString(), {
          headers: { accept: "application/json" },
          credentials: "same-origin",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const payload = (await response.json()) as Partial<BatchPayload<T>>;
        // The identity changed (or the grid unmounted) while this batch was in
        // flight: the list on screen is a different one, so leave it alone —
        // and never rewrite its address with this old batch's `page`.
        if (!aliveRef.current || generation !== generationRef.current) return;
        const batch = Array.isArray(payload.items) ? payload.items : [];
        // Defensive dedupe on the catalog identity: even a tie-heavy sort can
        // never paint the same card twice across batches.
        setItems((previous) => {
          const seen = new Set(previous.map((item) => idOfRef.current(item)));
          const added = batch.filter((item) => {
            const id = idOfRef.current(item);
            if (seen.has(id)) return false;
            seen.add(id);
            return true;
          });
          return added.length > 0 ? [...previous, ...added] : previous;
        });
        const through = Number.isInteger(payload.loadedThrough)
          ? Math.max(loadedThroughRef.current, payload.loadedThrough as number)
          : next;
        loadedThroughRef.current = through;
        setLoadedThrough(through);
        // An empty batch with "more" claimed would spin the sentinel; treat it
        // as the end of the list.
        const more = payload.hasMore === true && batch.length > 0;
        hasMoreRef.current = more;
        setHasMore(more);
        if (typeof payload.total === "number") setTotal(payload.total);
        if (batch.length > 0) setAnnouncement(loadedMessage(localeRef.current, batch.length));
        if (writeAddress) {
          window.history.replaceState(
            window.history.state,
            "",
            pageHref(baseHrefRef.current, through),
          );
        }
        // The address asks for (or has moved to) `?page=N`; the place the
        // shopper is reading must follow it, or Back would have no offset for
        // this URL. A rebuild leaves the saved address in place instead of
        // rewriting it batch by batch, so a remount still sees the page the
        // shopper asked for and does not stop at an intermediate batch.
        writeScroll(settledScrollRef.current);
        if (countAutoLoad) {
          autoLoadsRef.current += 1;
          setAutoLoads(autoLoadsRef.current);
        }
      } catch {
        // An abort is not a failure: the list was reset or the grid left.
        if (!aliveRef.current || generation !== generationRef.current) return;
        setFailed(true);
      } finally {
        if (generation === generationRef.current) {
          loadingRef.current = false;
          loadingPromiseRef.current = null;
          setLoading(false);
        }
        if (abortRef.current === controller) abortRef.current = null;
      }
    })();
    loadingPromiseRef.current = run;
    await run;
  }, []);

  // A client-side navigation away and Back restores the router's cached tree,
  // which can be the first batch even though the address asks for `?page=N`
  // (the pager grew with `replaceState`, which the router cache does not see).
  // Rebuild the missing batches before the scroll restore runs, and do not
  // count them against the four automatic loads the shopper already had.
  // A batch fetch can fail on a busy box, so each page gets bounded retries;
  // if the rebuild still cannot reach the address, the saved address is
  // requested from the server again (a full-document navigation), which paints
  // batches 1..N itself and lets the mount-only restore put the shopper back.
  useEffect(() => {
    const target = pageFromLocation();
    if (target <= loadedThroughRef.current) return;
    let cancelled = false;
    const timers = new Set<number>();
    const wait = (ms: number) =>
      new Promise<void>((resolve) => {
        const timer = window.setTimeout(() => {
          timers.delete(timer);
          resolve();
        }, ms);
        timers.add(timer);
      });
    rebuildingRef.current = true;
    setRebuilding(true);
    (async () => {
      let rebuilt = true;
      while (!cancelled && loadedThroughRef.current < target) {
        if (!hasMoreRef.current) break;
        const page = loadedThroughRef.current + 1;
        let advanced = false;
        for (let attempt = 0; attempt < REBUILD_ATTEMPTS && !cancelled; attempt += 1) {
          // A batch the shopper's own sentinel or the manual control started
          // is already on its way; wait for it instead of racing it.
          if (loadingRef.current) {
            await loadingPromiseRef.current;
          } else {
            await loadMore(false, false);
          }
          if (loadedThroughRef.current >= page) {
            advanced = true;
            break;
          }
          if (attempt < REBUILD_ATTEMPTS - 1) await wait(REBUILD_BACKOFF_MS[attempt]);
        }
        if (!advanced) {
          rebuilt = false;
          break;
        }
      }
      if (cancelled) return;
      if (!rebuilt) {
        // The cached tree could not be grown over the network. Re-request the
        // saved `?page=N` address from the server, which renders batches 1..N
        // itself; keep the resting offset under that address for the new
        // document to restore. The rebuild may already have rewritten the
        // address to the last batch it reached, so build the saved one rather
        // than reloading the current one. The reload cannot loop: a server
        // render of `?page=N` reaches N, or reports no more pages, so nothing
        // is left to rebuild.
        const savedHref = pageHref(baseHrefRef.current, target);
        rebuildingRef.current = false;
        setRebuilding(false);
        writeScrollForHref(savedHref, savedScrollRef.current ?? settledScrollRef.current);
        window.dispatchEvent(new Event("rc-batches-rebuild-failed"));
        window.location.replace(savedHref);
        return;
      }
      // Let the rebuilt rows paint before the restore measures the height.
      await new Promise<void>((resolve) => {
        window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()));
      });
      if (cancelled) return;
      rebuildingRef.current = false;
      setRebuilding(false);
      window.dispatchEvent(new Event("rc-batches-rebuilt"));
    })();
    return () => {
      cancelled = true;
      rebuildingRef.current = false;
      timers.forEach((timer) => window.clearTimeout(timer));
    };
    // A changed identity cancels a rebuild still running for the old list;
    // the new address starts at page 1, so there is nothing to rebuild.
  }, [loadMore, baseHref]);

  // Back from a product page: the server already reproduced the same loaded
  // list from `?page=N`, but the browser's own restoration clamps to the
  // height that exists at popstate and lands the shopper short of a long
  // restored grid. Remember where the shopper last rested (keyed by the
  // address they are on) and put them back once the restored batches have
  // painted enough height, with `history.scrollRestoration = "manual"` while
  // this document is doing the restoring.
  useEffect(() => {
    const saved = readSavedScroll();
    savedScrollRef.current = saved;
    let release: number | undefined;
    let stopRestore: (() => void) | undefined;
    let ignoreScrollUntil = 0;
    if (saved !== null) {
      // Keep the place the shopper is returning to as the settled offset, so
      // the rebuild's URL writes do not replace it with the first batch's 0.
      settledScrollRef.current = saved;
      restorePendingRef.current = true;
      window.history.scrollRestoration = "manual";
      window.dispatchEvent(
        new CustomEvent("rc-scroll-restore", { detail: { saved } }),
      );
      const timers: number[] = [];
      let cancelled = false;
      const stop = () => {
        cancelled = true;
        restorePendingRef.current = false;
        timers.forEach((timer) => window.clearTimeout(timer));
      };
      const restore = () => {
        if (cancelled) return;
        // Do not scroll against a document that is still shorter than the
        // saved offset: the browser would clamp and the retry would then
        // fight the shopper's own scrolling.
        if (scrollableHeight() + 2 < saved) return;
        window.scrollTo(0, saved);
        // While the cached tree is still being rebuilt, keep listening: a
        // later batch changes the document height, and the place must be put
        // back after the last of them paints, not halfway through.
        if (Math.abs(window.scrollY - saved) <= 2 && !rebuildingRef.current) {
          settledScrollRef.current = saved;
          stop();
          window.removeEventListener("load", restore);
          window.dispatchEvent(
            new CustomEvent("rc-scroll-restored", {
              detail: { saved, y: window.scrollY },
            }),
          );
        }
      };
      for (const ms of RESTORE_DELAYS_MS) timers.push(window.setTimeout(restore, ms));
      window.addEventListener("load", restore);
      // The pager tells us when the cached tree's missing batches have been
      // rebuilt. Measure then, and keep measuring for a moment after: React
      // can commit the last batch a frame or two after the fetch resolves,
      // and the first measurement would otherwise see a half-built document.
      const restoreAfterRebuild = () => {
        restore();
        if (cancelled) return;
        for (const ms of [100, 300, 800, 1500]) {
          timers.push(window.setTimeout(restore, ms));
        }
      };
      window.addEventListener("rc-batches-rebuilt", restoreAfterRebuild);
      // A real gesture (wheel, touch, key, pointer) before the retries finish
      // means the shopper has taken over; leave them where they are.
      const yieldToShopper = () => stop();
      window.addEventListener("wheel", yieldToShopper, { passive: true });
      window.addEventListener("touchstart", yieldToShopper, { passive: true });
      window.addEventListener("keydown", yieldToShopper);
      window.addEventListener("pointerdown", yieldToShopper);
      stopRestore = () => {
        stop();
        window.removeEventListener("load", restore);
        window.removeEventListener("rc-batches-rebuilt", restoreAfterRebuild);
        window.removeEventListener("wheel", yieldToShopper);
        window.removeEventListener("touchstart", yieldToShopper);
        window.removeEventListener("keydown", yieldToShopper);
        window.removeEventListener("pointerdown", yieldToShopper);
        window.history.scrollRestoration = "auto";
      };
      let releaseRounds = 0;
      const releaseWhenSettled = () => {
        if (cancelled) {
          stopRestore?.();
          return;
        }
        // Do not hand scroll restoration back while the rebuild is still
        // running: a slow batch would otherwise strand the shopper at the
        // cached first batch's clamped offset. Bounded so a hung fetch
        // cannot hold the browser's restoration forever.
        if (rebuildingRef.current && releaseRounds < 8) {
          releaseRounds += 1;
          release = window.setTimeout(releaseWhenSettled, 5000);
          return;
        }
        stopRestore?.();
      };
      release = window.setTimeout(releaseWhenSettled, RESTORE_RELEASE_MS);
    } else {
      settledScrollRef.current = window.scrollY;
      // A mount with no saved offset can still inherit a clamped scroll from
      // the cached tree. That clamp is not the shopper's resting place, so
      // ignore scrolls briefly instead of settling it under the address the
      // router is about to set.
      if (window.scrollY > 0) ignoreScrollUntil = Date.now() + 600;
    }

    // Save the shopper's resting position for this address, so any way they
    // leave — a card link, a header search, a variant chip — can be undone by
    // Back. `pagehide` and `visibilitychange` fire for a full document
    // navigation; the settle write already covers client-side navigation.
    let settle: number | undefined;
    let lastUserScrollAt = 0;
    const remember = () => writeScroll(settledScrollRef.current);
    const onScroll = () => {
      // A tap can scroll the tapped card into view just before navigation
      // (Playwright's scrollIntoView, a focused link). That scroll is not the
      // place the shopper was reading, so it must not replace the saved one.
      if (Date.now() < ignoreScrollUntil) return;
      // While a saved offset is being restored, the browser's short-page
      // clamp and the rebuild's own scrolls are not the shopper's resting
      // place: keep the saved offset until the restore lands (or a gesture
      // stops it, which clears the flag).
      if (restorePendingRef.current) return;
      if (settle !== undefined) window.clearTimeout(settle);
      settle = window.setTimeout(() => {
        settledScrollRef.current = window.scrollY;
        remember();
      }, SCROLL_SETTLE_MS);
    };
    const noteUserScroll = () => {
      lastUserScrollAt = Date.now();
    };
    const markLeaving = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element) || !target.closest('a[href*="/product/"]')) return;
      ignoreScrollUntil = Date.now() + LEAVE_GUARD_MS;
      // Flush a pending settle only when the shopper really scrolled; a
      // tap-driven scroll must not become the resting position.
      if (settle !== undefined) {
        window.clearTimeout(settle);
        settle = undefined;
        if (Date.now() - lastUserScrollAt < USER_SCROLL_WINDOW_MS) {
          settledScrollRef.current = window.scrollY;
          remember();
        }
      }
    };
    const onHide = () => remember();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") remember();
    };
    window.addEventListener("wheel", noteUserScroll, { passive: true });
    window.addEventListener("touchmove", noteUserScroll, { passive: true });
    window.addEventListener("keydown", noteUserScroll);
    window.addEventListener("pointerdown", markLeaving, true);
    window.addEventListener("click", markLeaving, true);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("wheel", noteUserScroll);
      window.removeEventListener("touchmove", noteUserScroll);
      window.removeEventListener("keydown", noteUserScroll);
      window.removeEventListener("pointerdown", markLeaving, true);
      window.removeEventListener("click", markLeaving, true);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("pagehide", onHide);
      document.removeEventListener("visibilitychange", onVisibility);
      if (settle !== undefined) window.clearTimeout(settle);
      if (release !== undefined) window.clearTimeout(release);
      stopRestore?.();
      // No blanket write on unmount: a router remount during a Back can
      // unmount a mount that never found a saved offset (it mounted before
      // the address was set), and writing its initial scroll here would
      // overwrite the real saved offset under the grown address. The settle,
      // the product-tap flush and pagehide/visibility already persist it.
    };
  }, []);

  // The sentinel sits about one screen before the bottom. Re-subscribing after
  // each batch is deliberate: a short grid keeps the sentinel on screen, and a
  // fresh observe() reports that state so the next batch is requested — one
  // fetch at a time, never a prefetch. It stays disconnected while the pager
  // rebuilds a cached tree, so the two cannot fetch the same batch.
  useEffect(() => {
    if (!hasMore || manualOnly || rebuilding) return;
    const sentinel = sentinelRef.current;
    if (!sentinel) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void loadMore();
      },
      { rootMargin: "0px 0px 100% 0px", threshold: 0 },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, manualOnly, rebuilding, items.length, loadMore]);

  return {
    items,
    loading,
    failed,
    hasMore,
    total,
    manualOnly,
    announcement,
    sentinelRef,
    nextHref: pageHref(baseHref, loadedThrough + 1),
    loadMore: () => {
      void loadMore();
    },
  };
}
