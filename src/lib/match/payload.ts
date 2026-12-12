import type { RawProduct } from "@/lib/retailers/types";

/**
 * The payload a stored raw offer was resolved from.
 *
 * It lives here, apart from the repair lane, because every re-resolution path
 * reads it: the rebuild chunk, the pre-rebuild delta, the repair split and the
 * scoped re-check. A shared reader keeps them from disagreeing about what an
 * unusable payload is.
 */
export function rawFromPayload(payload: unknown): RawProduct | null {
  if (typeof payload !== "object" || payload === null) return null;
  const record = payload as Record<string, unknown>;
  const title = typeof record.title === "string" ? record.title.trim() : "";
  const externalId = typeof record.externalId === "string" ? record.externalId : "";
  const sourceUrl = typeof record.sourceUrl === "string" ? record.sourceUrl : "";
  const priceKwd = typeof record.priceKwd === "string" ? record.priceKwd : "";
  if (!title || !externalId || !sourceUrl || !priceKwd) return null;
  const fetchedAt =
    typeof record.fetchedAt === "string" || record.fetchedAt instanceof Date
      ? new Date(record.fetchedAt)
      : new Date();
  return {
    ...(record as unknown as RawProduct),
    title,
    brand: typeof record.brand === "string" ? record.brand : undefined,
    categorySlug: typeof record.categorySlug === "string" ? record.categorySlug : undefined,
    attributes:
      typeof record.attributes === "object" && record.attributes !== null
        ? (record.attributes as Record<string, string>)
        : {},
    externalId,
    sourceUrl,
    priceKwd,
    fetchedAt,
    identities: Array.isArray(record.identities)
      ? (record.identities as unknown[]).filter(
          (value): value is RawProduct["identities"][number] =>
            typeof value === "object" &&
            value !== null &&
            typeof (value as { kind?: unknown }).kind === "string" &&
            typeof (value as { value?: unknown }).value === "string",
        )
      : [],
    imageUrls: Array.isArray(record.imageUrls)
      ? (record.imageUrls as unknown[]).filter(
          (value): value is string => typeof value === "string" && value.length > 0,
        )
      : [],
    inStock: record.inStock === true,
  };
}
