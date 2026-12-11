import { localizedAgeFor } from "@/lib/relative-time";
import { type Locale } from "@/lib/i18n";
import { storesLineText } from "@/lib/i18n-age";

/**
 * REEA-1773 (Recovery Plan §5.1) — the ONE quiet provenance line a shopper
 * surface is allowed to carry:
 *
 *   Prices from 7 Kuwait stores · updated 2 hr ago
 *
 * It replaces the LIVE clock ticker, the coverage counters, the PARTIAL
 * stamps and the "how coverage is counted" disclosures. `stores` is the number
 * of Kuwait retailers whose offers actually render on this page, and
 * `collectedAt` is the collection moment of those offers.
 *
 * Hydration safety: `nowMs` must be the surface's ONE baked server clock (the
 * same value its other age labels use), never `Date.now()` inside a client
 * render. With no clock the age clause is omitted rather than computed twice.
 */
export default function StoresLine({
  stores,
  collectedAt,
  nowMs,
  locale,
  className,
}: {
  /** Kuwait retailers whose offers render on this surface. 0 renders nothing. */
  stores: number;
  /** ISO collection stamp of the newest rendered offer, when there is one. */
  collectedAt?: string;
  /** The surface's baked clock (server render). */
  nowMs?: number;
  locale: Locale;
  className?: string;
}) {
  if (!Number.isFinite(stores) || stores <= 0) return null;
  const ms = collectedAt ? Date.parse(collectedAt) : NaN;
  const age =
    Number.isFinite(ms) && Number.isFinite(nowMs) ? localizedAgeFor(locale, ms, nowMs as number) : null;
  return (
    <p className={className ? `rc-stores-line ${className}` : "rc-stores-line"} data-stores-line="true">
      {storesLineText(locale, stores, age)}
    </p>
  );
}
