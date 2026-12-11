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

/** A stated capacity with the letters glued to it ("8gbram") and the word that
 *  follows it, so "8GB RAM" can be told apart from the storage beside it. */
const CAPACITY_TOKEN_RE = /(\d+(?:\.\d+)?)\s?(gb|tb)([a-zء-ي]*)/gi;
const RAM_WORD_RE = /^(ram|رام|ذاكرة)$/i;
const NEXT_WORD_RE = /^[\s,;/|+&()\-–—]*([\p{L}]+)/u;

/**
 * The storage a title states. A title can state the RAM before the storage
 * ("… 8GB RAM 256GB …"), so the FIRST `<n> GB` token is not the storage: the
 * largest stated capacity is the storage and the smaller RAM-qualified
 * figures are not. When the title states only the RAM, there is no storage to
 * read, so the figure stays as before rather than dropping the chip.
 */
function titleStorageOf(title: string): string | undefined {
  let storage: { gb: number; label: string } | undefined;
  let ramOnly: { gb: number; label: string } | undefined;
  for (const match of title.matchAll(CAPACITY_TOKEN_RE)) {
    const gb = Number(match[1]) * (match[2].toLowerCase() === "tb" ? 1024 : 1);
    const label = `${match[1]} ${match[2].toUpperCase()}`;
    const glued = match[3].toLowerCase();
    const rest = title.slice((match.index ?? 0) + match[0].length);
    const nextWord = NEXT_WORD_RE.exec(rest)?.[1]?.toLowerCase() ?? "";
    const ramQualified = glued === "ram" || (glued === "" && RAM_WORD_RE.test(nextWord));
    const best = ramQualified ? ramOnly : storage;
    if (!best || gb > best.gb) {
      if (ramQualified) ramOnly = { gb, label };
      else storage = { gb, label };
    }
  }
  return (storage ?? ramOnly)?.label;
}

export function variantAxesOf(
  specs: Record<string, string> | null | undefined,
  titleEn: string,
): VariantAxes {
  const attributes = specs ?? {};
  const titleStorage = titleStorageOf(titleEn);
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
