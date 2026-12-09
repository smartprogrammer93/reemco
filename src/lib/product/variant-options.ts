/**
 * The axes a product page's variant picker reads (storage, size, colour).
 *
 * Derived from the catalog's own attributes first and, when the source
 * publishes none, from the product title. Pure and shared: the server builds
 * the family's picker rows with it, and the painted product's own axes come
 * from the same function, so the picker can never label one row differently
 * from the page it opens.
 */

export interface VariantAxes {
  storage?: string;
  size?: string;
  colour?: string;
}

const COLOUR_RE =
  /\b(black|white|silver|grey|gray|gold|blue|red|green|purple|pink|beige|titanium|graphite|midnight|starlight|orange|mint)\b/i;

/** "256gb" → "256 GB", so two rows of the same capacity collapse to one chip. */
export function normalizeStorage(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const match = value.match(/^(\d+(?:\.\d+)?)\s*(GB|TB)$/i);
  return match ? `${match[1]} ${match[2].toUpperCase()}` : value;
}

export function variantAxesOf(
  specs: Record<string, string> | null | undefined,
  titleEn: string,
): VariantAxes {
  const attributes = specs ?? {};
  const titleStorage = titleEn.match(/\b(\d+(?:\.\d+)?)\s?(GB|TB)\b/i)?.slice(1, 3).join(" ");
  const titleColour = titleEn.match(COLOUR_RE)?.[1];
  // Only the axes this row actually has: an undefined key would ride the
  // flight payload as "$undefined" on every variant row.
  const storage = normalizeStorage(
    attributes.storage ?? attributes.Storage ?? attributes["Storage Capacity"] ?? titleStorage,
  );
  const size = attributes.size ?? attributes["Screen Size"];
  const colour = attributes.colour ?? attributes.color ?? attributes.Color ?? titleColour;
  return {
    ...(storage ? { storage } : {}),
    ...(size ? { size } : {}),
    ...(colour ? { colour } : {}),
  };
}
