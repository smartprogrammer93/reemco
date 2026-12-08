/**
 * Department tile art — a placeholder inline SVG sprite until the Graphic
 * Designer's illustrated tiles land (REEA-1869). One sprite per page, 8
 * symbols, no image request: the tiles paint with the document, which keeps
 * them out of the LCP path and off the page-weight budget.
 *
 * Line art on the brand ink, with saffron only for the one accent each tile
 * earns. Replace a symbol's body with the final art; the ids are the contract
 * (`lib/departments.ts` artSymbol).
 */
export function DepartmentArtSprite() {
  return (
    <svg aria-hidden focusable="false" style={{ position: "absolute", width: 0, height: 0, overflow: "hidden" }}>
      <defs>
        <symbol id="dept-art-electronics" viewBox="0 0 64 64">
          <rect x="18" y="9" width="28" height="46" rx="6" fill="none" stroke="currentColor" strokeWidth="2.4" />
          <path d="M27 14h10" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
          <circle cx="32" cy="47" r="2.4" fill="currentColor" />
          <path d="M12 24a24 24 0 0 1 4-6M12 24v-5M12 24h5" stroke="var(--color-accent)" strokeWidth="2.2" strokeLinecap="round" fill="none" />
        </symbol>
        <symbol id="dept-art-home-furniture" viewBox="0 0 64 64">
          <path d="M14 44v-9a4 4 0 0 1 4-4h28a4 4 0 0 1 4 4v9" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
          <path d="M10 44h44v6H10z" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round" />
          <path d="M20 31v-6a3 3 0 0 1 3-3h18a3 3 0 0 1 3 3v6" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
          <rect x="24" y="24" width="8" height="7" rx="1.5" fill="var(--color-accent)" opacity="0.85" />
        </symbol>
        <symbol id="dept-art-fashion" viewBox="0 0 64 64">
          <path d="M22 14h20l-3 6 8 24H17l8-24z" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round" />
          <path d="M22 14a10 10 0 0 1 20 0" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
          <circle cx="32" cy="9" r="2.2" fill="var(--color-accent)" />
        </symbol>
        <symbol id="dept-art-beauty-care" viewBox="0 0 64 64">
          <rect x="14" y="26" width="12" height="26" rx="2.5" fill="none" stroke="currentColor" strokeWidth="2.4" />
          <path d="M17 26v-6h6v6" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round" />
          <rect x="36" y="18" width="12" height="34" rx="2.5" fill="none" stroke="currentColor" strokeWidth="2.4" />
          <path d="M39 18v-7h6v7" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round" />
          <rect x="39" y="27" width="6" height="12" rx="1.5" fill="var(--color-accent)" opacity="0.8" />
        </symbol>
        <symbol id="dept-art-groceries" viewBox="0 0 64 64">
          <path d="M13 24h38l-4 26H17z" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round" />
          <path d="M24 24v-6a8 8 0 0 1 16 0v6" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
          <circle cx="24" cy="34" r="2.6" fill="currentColor" />
          <circle cx="32" cy="37" r="2.6" fill="var(--color-accent)" />
          <circle cx="40" cy="33" r="2.6" fill="currentColor" />
        </symbol>
        <symbol id="dept-art-pharmacy-health" viewBox="0 0 64 64">
          <rect x="14" y="14" width="36" height="36" rx="9" fill="none" stroke="currentColor" strokeWidth="2.4" />
          <path d="M32 22v20M22 32h20" stroke="var(--color-accent)" strokeWidth="3.2" strokeLinecap="round" />
        </symbol>
        <symbol id="dept-art-toys" viewBox="0 0 64 64">
          <circle cx="24" cy="22" r="6" fill="none" stroke="currentColor" strokeWidth="2.4" />
          <circle cx="40" cy="22" r="6" fill="none" stroke="currentColor" strokeWidth="2.4" />
          <rect x="18" y="34" width="28" height="18" rx="3" fill="none" stroke="currentColor" strokeWidth="2.4" />
          <rect x="26" y="40" width="12" height="12" rx="2" fill="var(--color-accent)" opacity="0.8" />
        </symbol>
        <symbol id="dept-art-deals" viewBox="0 0 64 64">
          <path d="M33 10 54 31 36 49 15 28V12z" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round" />
          <circle cx="24" cy="21" r="3" fill="currentColor" />
          <path d="M38 28l-8 12M32 28h.01M40 40h.01" stroke="var(--color-accent)" strokeWidth="2.8" strokeLinecap="round" />
        </symbol>
      </defs>
    </svg>
  );
}

/** One tile illustration from the sprite. Decorative: the label carries meaning. */
export function DepartmentArt({ symbol, className }: { symbol: string; className?: string }) {
  return (
    <svg viewBox="0 0 64 64" aria-hidden focusable="false" className={className}>
      <use href={`#${symbol}`} />
    </svg>
  );
}
