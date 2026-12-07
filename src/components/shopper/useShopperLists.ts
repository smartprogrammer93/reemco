"use client";

/**
 * The device-local wishlist and compare lists, as React state.
 *
 * `useSyncExternalStore` is the hydration-safe path here: the server snapshot
 * is the frozen empty value (so SSR paints a neutral card and never guesses at
 * device storage), and the browser snapshot is the validated record. React
 * swaps in the client value after hydration, so there is no #418 and no
 * `Date.now()`/`Math.random()` in render.
 *
 * Writes go through one function that persists, invalidates the cached
 * snapshot and notifies every subscriber, so a save on a results card and the
 * wishlist page can never disagree. A `storage` event keeps other tabs in
 * step.
 */

import { useCallback, useSyncExternalStore } from "react";
import {
  EMPTY_LISTS,
  LISTS_STORAGE_KEY,
  clearSaved,
  parseShopperLists,
  removeSaved,
  serializeShopperLists,
  toggleSaved,
  type SavedProduct,
  type ShopperListKind,
  type ShopperLists,
  type ToggleResult,
} from "@/lib/shopper-list";

type Cache = { raw: string | null; lists: ShopperLists };

let cache: Cache | null = null;
const listeners = new Set<() => void>();

function readRaw(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(LISTS_STORAGE_KEY);
  } catch {
    // Storage disabled (private mode, quota policy): an empty list is honest.
    return null;
  }
}

function getSnapshot(): ShopperLists {
  const raw = readRaw();
  if (cache && cache.raw === raw) return cache.lists;
  cache = { raw, lists: parseShopperLists(raw) };
  return cache.lists;
}

function getServerSnapshot(): ShopperLists {
  return EMPTY_LISTS;
}

function notify() {
  for (const listener of listeners) listener();
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === LISTS_STORAGE_KEY) {
      cache = null;
      notify();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onStorage);
  };
}

function write(next: ShopperLists) {
  try {
    window.localStorage.setItem(LISTS_STORAGE_KEY, serializeShopperLists(next));
  } catch {
    // Keep the in-memory snapshot usable for this page view even when the
    // write fails; nothing else depends on persistence.
  }
  cache = { raw: readRaw(), lists: next };
  notify();
}

export type ShopperListsApi = {
  lists: ShopperLists;
  toggle: (kind: ShopperListKind, item: SavedProduct) => ToggleResult;
  remove: (kind: ShopperListKind, id: string) => void;
  clear: (kind: ShopperListKind) => void;
};

export function useShopperLists(): ShopperListsApi {
  const lists = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  const toggle = useCallback((kind: ShopperListKind, item: SavedProduct): ToggleResult => {
    const { lists: next, result } = toggleSaved(getSnapshot(), kind, item);
    if (result !== "full") write(next);
    return result;
  }, []);

  const remove = useCallback((kind: ShopperListKind, id: string) => {
    write(removeSaved(getSnapshot(), kind, id));
  }, []);

  const clear = useCallback((kind: ShopperListKind) => {
    write(clearSaved(getSnapshot(), kind));
  }, []);

  return { lists, toggle, remove, clear };
}

/** Read the current lists outside React (a click handler that needs a count). */
export function currentShopperLists(): ShopperLists {
  return getSnapshot();
}
