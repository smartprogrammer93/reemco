/**
 * Registered retailer ingesters. Adding a retailer means adding its
 * `RetailerSource` here and a row in the catalog (the worker upserts it from
 * the source on first run).
 *
 * REEA-1780 — the six Kuwait Shopify storefronts share one parser and one
 * source factory; only the store identity and politeness differ.
 */
import type { RetailerSource } from "@/lib/retailers/types";
import { astoreSource } from "@/lib/retailers/astore/source";
import { blinkSource } from "@/lib/retailers/blink/source";
import { quadraSource } from "@/lib/retailers/quadra/source";
import { switchSource } from "@/lib/retailers/switch/source";
import { wibiSource } from "@/lib/retailers/wibi/source";
import { zayoomSource } from "@/lib/retailers/zayoom/source";

export const RETAILER_SOURCES: Record<string, RetailerSource> = {
  [astoreSource.slug]: astoreSource,
  [blinkSource.slug]: blinkSource,
  [quadraSource.slug]: quadraSource,
  [switchSource.slug]: switchSource,
  [wibiSource.slug]: wibiSource,
  [zayoomSource.slug]: zayoomSource,
};

export function sourceFor(slug: string): RetailerSource | null {
  return RETAILER_SOURCES[slug] ?? null;
}

export function registeredSources(): RetailerSource[] {
  return Object.values(RETAILER_SOURCES);
}
