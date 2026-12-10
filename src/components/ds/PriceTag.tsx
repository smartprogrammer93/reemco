import { formatKwd, discountLabel, type Locale } from "./format";

export type PriceTagSize = "card" | "deal" | "pdp";

const sizeClass: Record<PriceTagSize, string> = {
  card: "text-[18px] leading-[1.2]",
  deal: "text-[clamp(17px,4.6vw,20px)] leading-[1.2]",
  pdp: "text-[32px] leading-[1.15]",
};

const badgeSize: Record<PriceTagSize, string> = {
  card: "text-[10.5px]",
  deal: "text-[12px]",
  pdp: "text-[12px]",
};

/**
 * PriceTag — the only place a shopper price is rendered.
 * KWD, always three decimals, bidi-isolated, tabular numerals.
 * The was-price is only ever a price we observed in our own history.
 */
export function PriceTag({
  amount,
  was,
  locale,
  size = "card",
  showDiscount = true,
}: {
  amount: number;
  was?: number;
  locale: Locale;
  size?: PriceTagSize;
  showDiscount?: boolean;
}) {
  const drop = was !== undefined ? discountLabel(amount, was) : null;
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-2 gap-y-1">
      <bdi dir="ltr" className={`numeric whitespace-nowrap font-bold tracking-[-0.3px] text-ink ${sizeClass[size]}`}>
        {formatKwd(amount, locale)}
      </bdi>
      {was !== undefined && (
        <bdi dir="ltr" className="numeric text-[13px] font-normal text-ink-subtle line-through">
          {formatKwd(was, locale)}
        </bdi>
      )}
      {showDiscount && drop && (
        <span
          dir="ltr"
          className={`rounded-[5px] bg-accent-100 px-1.5 py-0.5 font-bold text-accent-700 dark:bg-accent-900 dark:text-accent-200 ${badgeSize[size]}`}
        >
          {drop}
        </span>
      )}
    </span>
  );
}
