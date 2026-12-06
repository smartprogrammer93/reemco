/** URL slug used for catalog products and category paths. */
import { createHash } from "node:crypto";

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 72);
}

/** Stable catalog slug: readable title plus a short hash so two same-titled
 *  products never collide. */
export function productSlug(title: string, identityKey: string): string {
  const base = slugify(title) || "product";
  const hash = createHash("sha1").update(identityKey).digest("hex").slice(0, 8);
  return `${base}-${hash}`;
}
