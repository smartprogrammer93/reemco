/**
 * Registered retailer ingesters. Adding a retailer means adding its
 * `RetailerSource` here and a row in the catalog (the worker upserts it from
 * the source on first run).
 */
import type { RetailerSource } from "@/lib/retailers/types";
import { blinkSource } from "@/lib/retailers/blink/source";

export const RETAILER_SOURCES: Record<string, RetailerSource> = {
  [blinkSource.slug]: blinkSource,
};

export function sourceFor(slug: string): RetailerSource | null {
  return RETAILER_SOURCES[slug] ?? null;
}

export function registeredSources(): RetailerSource[] {
  return Object.values(RETAILER_SOURCES);
}
