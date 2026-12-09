import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * Department tile art — the committed v2 sprite, inlined once per page.
 *
 * The sprite is the one source: `public/design/departments/departments.svg`.
 * The contact sheet and the contract test read the same file, so the art
 * cannot drift from the evidence. Ids are the contract
 * (`lib/departments.ts` artSymbol): dept-art-electronics,
 * dept-art-home-furniture, dept-art-fashion, dept-art-beauty-care,
 * dept-art-groceries, dept-art-pharmacy-health, dept-art-toys, dept-art-deals.
 */
const SPRITE = readFileSync(
  path.join(process.cwd(), "public", "design", "departments", "departments.svg"),
  "utf8",
);

export function DepartmentArtSprite() {
  return (
    <div
      aria-hidden
      style={{ position: "absolute", width: 0, height: 0, overflow: "hidden" }}
      dangerouslySetInnerHTML={{ __html: SPRITE }}
    />
  );
}

/** One tile illustration from the sprite. Decorative: the label carries meaning. */
export function DepartmentArt({ symbol, className }: { symbol: string; className?: string }) {
  return (
    <svg viewBox="0 0 120 120" aria-hidden focusable="false" className={className}>
      <use href={`#${symbol}`} />
    </svg>
  );
}
