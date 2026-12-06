/**
 * Registered retailer ingesters. Adding a retailer means adding its
 * `RetailerSource` here and a row in the catalog (the worker upserts it from
 * the source on first run).
 *
 * The six Kuwait Shopify storefronts share one parser and one source factory;
 * only the store identity and politeness differ. Xcite, Eureka and Best
 * Al-Yousifi are the Wave-1 electronics and appliance catalogs.
 */
import type { RetailerSource } from "@/lib/retailers/types";
import { astoreSource } from "@/lib/retailers/astore/source";
import { bestSource } from "@/lib/retailers/best/source";
import { blinkSource } from "@/lib/retailers/blink/source";
import { eurekaSource } from "@/lib/retailers/eureka/source";
import { quadraSource } from "@/lib/retailers/quadra/source";
import { switchSource } from "@/lib/retailers/switch/source";
import { wibiSource } from "@/lib/retailers/wibi/source";
import { xciteSource } from "@/lib/retailers/xcite/source";
import { zayoomSource } from "@/lib/retailers/zayoom/source";

export const RETAILER_SOURCES: Record<string, RetailerSource> = {
  [astoreSource.slug]: astoreSource,
  [bestSource.slug]: bestSource,
  [blinkSource.slug]: blinkSource,
  [eurekaSource.slug]: eurekaSource,
  [quadraSource.slug]: quadraSource,
  [switchSource.slug]: switchSource,
  [wibiSource.slug]: wibiSource,
  [xciteSource.slug]: xciteSource,
  [zayoomSource.slug]: zayoomSource,
};

export function sourceFor(slug: string): RetailerSource | null {
  return RETAILER_SOURCES[slug] ?? null;
}

export function registeredSources(): RetailerSource[] {
  return Object.values(RETAILER_SOURCES);
}
