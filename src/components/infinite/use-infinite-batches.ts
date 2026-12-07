"use client";

import { useCallback, useEffect, useRef, useState } from "react";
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
 * loaded list from the server. No clock, no locale formatting and no random
 * value is read during render, so hydration cannot disagree with the server.
 */

export const MAX_AUTO_LOADS = 4;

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

  const loadingRef = useRef(false);
  const loadedThroughRef = useRef(initialPage);
  const hasMoreRef = useRef(initialHasMore);
  const autoLoadsRef = useRef(0);
  const idOfRef = useRef(idOf);
  const endpointRef = useRef(endpoint);
  const baseHrefRef = useRef(baseHref);
  const localeRef = useRef(locale);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    idOfRef.current = idOf;
    endpointRef.current = endpoint;
    baseHrefRef.current = baseHref;
    localeRef.current = locale;
  });

  const manualOnly = autoLoads >= MAX_AUTO_LOADS || failed;

  const loadMore = useCallback(async () => {
    if (loadingRef.current || !hasMoreRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    setFailed(false);
    const next = loadedThroughRef.current + 1;
    try {
      const url = new URL(endpointRef.current, window.location.origin);
      url.searchParams.set("page", String(next));
      const response = await fetch(url.toString(), {
        headers: { accept: "application/json" },
        credentials: "same-origin",
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = (await response.json()) as Partial<BatchPayload<T>>;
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
      window.history.replaceState(
        window.history.state,
        "",
        pageHref(baseHrefRef.current, through),
      );
      autoLoadsRef.current += 1;
      setAutoLoads(autoLoadsRef.current);
    } catch {
      setFailed(true);
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }, []);

  // Back from a product page: the server already reproduced the same loaded
  // list from `?page=N`, but the browser's own scroll restoration is
  // unreliable across a full document navigation (Next's router owns
  // popstate). Save the position under the exact URL before leaving and put
  // it back once this document has painted.
  useEffect(() => {
    // Restore is keyed on the URL this document was loaded with (the Back
    // URL, `?page=N`). Saving must read the URL at pagehide time, because the
    // pager's replaceState has moved it past the mount URL by then.
    const restoreKey = `rc-scroll:${window.location.pathname}${window.location.search}`;
    const saved = window.sessionStorage.getItem(restoreKey);
    if (saved !== null) {
      window.sessionStorage.removeItem(restoreKey);
      const y = Number(saved);
      if (Number.isFinite(y) && y > 0) {
        const restore = () => window.scrollTo(0, y);
        requestAnimationFrame(restore);
        window.setTimeout(restore, 150);
        window.setTimeout(restore, 600);
        window.setTimeout(restore, 1200);
      }
    }
    const save = () => {
      try {
        const key = `rc-scroll:${window.location.pathname}${window.location.search}`;
        window.sessionStorage.setItem(key, String(window.scrollY));
      } catch {
        // Storage can be unavailable (private mode); the server list still
        // reproduces, only the scroll offset is lost.
      }
    };
    window.addEventListener("pagehide", save);
    return () => window.removeEventListener("pagehide", save);
  }, []);

  // The sentinel sits about one screen before the bottom. Re-subscribing after
  // each batch is deliberate: a short grid keeps the sentinel on screen, and a
  // fresh observe() reports that state so the next batch is requested — one
  // fetch at a time, never a prefetch.
  useEffect(() => {
    if (!hasMore || manualOnly) return;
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
  }, [hasMore, manualOnly, items.length, loadMore]);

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
