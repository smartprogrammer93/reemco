import { type Locale } from "@/lib/i18n";
import { fill } from "@/lib/fill";
import { clientLocale } from "@/lib/locale-pref";
// REEA-1451 — the row definition + builder now live in a pure lib so the
// weekly coupon-coverage counter folds the SAME predicate this line renders
// (lib/coupon-rows.ts). No second, hand-rolled definition.
import type { CouponRow } from "@/lib/coupon-rows";
import { absoluteStamp } from "@/lib/relative-time";
import { useStrings } from "@/components/StringsProvider";

/**
 * REEA-760 — coupon honesty line (design spec eb16258c on REEA-746, ACCEPTed
 * via REEA-748; PM brief 58623331). One flex row per issuing retailer inside
 * the card coupon slot: chip → attribution → applied amount/effective number.
 *
 * REEA-1177 AC 6a-2/6a-3 — the line states the APPLIED amount (listed −
 * price) for the row it sits on, or "up to … off at checkout" when the
 * coupon is conditional and its applied value is unknown. A `code:null`
 * entry whose amount is the offer's own was-price markdown is filtered out
 * before this line ever renders (it is the card's composition statement, not
 * a coupon).
 *
 * REEA-1466 AC-1/AC-4 — a live record also states the retailer's own TERMS
 * (with a link to the exact source URL the record was fetched from) and the
 * record's fetch time. A record fetched more than 24 h ago renders STALE: it
 * keeps its terms and chip but claims no live discount (no applied/effective
 * figure), so a replayed coupon can never masquerade as a current one.
 */
/**
 * One coupon row: `.coupon-badge` chip → `.coupon-via` attribution →
 * `.coupon-applied` amount / `.coupon-effective` number / `.coupon-terms`
 * retailer terms / `.coupon-stamp` fetch time. Layout rides the existing
 * utilities (flex-wrap, gap-x-2/gap-y-1 = the sheet's --rc-space-2/--rc-space-1
 * steps, mt-2 seats the line under the offer row); typography and the
 * responsive chip caps live in the globals.css component table from existing
 * tokens — zero new custom properties. Merchant name and the figures ride
 * <bdi> isolates so RTL flow never reorders them.
 */
export default function CouponLine({
  row,
  locale,
}: {
  row: CouponRow;
  /** REEA-279 chrome locale resolved server-side; client chain otherwise. */
  locale?: Locale;
}) {
  const t = useStrings();
  // Chip: code verbatim in BOTH locales (Latin codes render as-is), else the
  // exact auto-note — the one-step redeemability of the accepted spec.
  const chip = row.coupon.code?.trim() || t.couponAutoNote;
  const source = row.coupon.sourceUrl?.trim() || null;
  const fetched = row.fetchedAt ? absoluteStamp(row.fetchedAt) : null;
  // AC-4 — a stale record states its fetch moment and claims no live discount.
  const live = !row.stale;
  return (
    <p className="coupon-line mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="coupon-badge inline-flex min-w-0 items-center overflow-hidden text-ellipsis whitespace-nowrap">
        <>{chip}</>
      </span>
      <span className="coupon-via">
        {`${t.couponViaLead} `}
        <bdi>{row.merchant}</bdi>
      </span>
      {live && row.appliedLabel != null ? (
        <span className="coupon-applied">
          {`${fill(t.couponAppliedAtCheckout, { x: row.appliedLabel })}`}
        </span>
      ) : live && row.upToLabel != null ? (
        <span className="coupon-applied">
          {`${fill(t.couponUpTo, { x: row.upToLabel })}`}
        </span>
      ) : null}
      {row.termsLabel != null &&
        (source ? (
          <a
            className="coupon-terms"
            href={source}
            target="_blank"
            rel="noopener noreferrer"
            title={`${t.couponSourceLead}: ${source}`}
          >
            {row.termsLabel}
          </a>
        ) : (
          <span className="coupon-terms">{row.termsLabel}</span>
        ))}
      {live && row.effectiveLabel != null && (
        <span className="coupon-effective">
          {`${t.couponEffectiveLead} `}
          <bdi>{row.effectiveLabel}</bdi>
        </span>
      )}
      {fetched != null && (
        <span className="coupon-stamp">
          {row.stale ? fill(t.couponStaleChecked, { x: fetched }) : fill(t.couponChecked, { x: fetched })}
        </span>
      )}
    </p>
  );
}
