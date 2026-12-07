"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

/**
 * True once the browser is rendering, false during the server render.
 *
 * Used by the device-local screens (wishlist, compare) to paint the design
 * system's skeleton on the server and the real list after hydration, without a
 * `setState` inside an effect. The server snapshot is a constant `false`, so
 * SSR and the hydration pass agree; React swaps the value in afterwards.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
}
