"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

/**
 * True only after hydration. The server render (and the hydration render that
 * must match it) gets `false`, so a component can keep the server value for
 * the first paint and read the live address afterwards without a
 * setState-in-effect cascade.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
}
