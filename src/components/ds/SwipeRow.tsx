import type { ReactNode } from "react";

/**
 * A product row that is a swipe carousel on a phone and the spec's grid on a
 * wider screen (plan D3.3 item 6).
 *
 * Phone: a horizontal scroll container with CSS scroll-snap — no JS, no
 * computed scroll positions (in RTL `scrollLeft` is negative in Chrome, so
 * nothing here reads it). Cards are ~43vw so the next one peeks, the way
 * Noon/Talabat rows do. Tablet/desktop: the same children in the 2/4-column
 * grid the design spec defines.
 */
export function SwipeRow({
  children,
  label,
  className = "",
}: {
  children: ReactNode;
  label?: string;
  className?: string;
}) {
  return (
    <ul
      aria-label={label}
      className={`mt-4 flex list-none gap-3 overflow-x-auto p-0 pb-1 snap-x snap-mandatory [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [margin-inline:calc(-1*var(--gutter-mobile))] [padding-inline:var(--gutter-mobile)] [scroll-padding-inline:var(--gutter-mobile)] md:grid md:grid-cols-2 md:gap-4 md:overflow-visible lg:grid-cols-4 lg:gap-5 md:[margin-inline:0] md:[padding-inline:0] md:[scroll-padding-inline:0] ${className}`}
    >
      {children}
    </ul>
  );
}

/** One card in a SwipeRow. The phone width leaves the next card peeking. */
export function SwipeRowItem({ children }: { children: ReactNode }) {
  return (
    <li className="min-w-0 shrink-0 basis-[40vw] snap-start md:basis-auto md:shrink">
      {children}
    </li>
  );
}
