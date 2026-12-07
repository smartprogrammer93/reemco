/**
 * Store-wide commercial facts a Kuwait retailer publishes: its standard
 * delivery fee and ETA, the payment methods it accepts, and the warranty
 * provenance of the stock it sells.
 *
 * These are retailer rules, not offers: a Shopify `products.json` item rarely
 * repeats the store's shipping fee or checkout methods, so the ingester
 * declares the retailer's published policy once and the worker fills it into
 * every offer that does not state its own value. The listing always wins where
 * it is specific (a free-delivery item, an "International warranty" line, a
 * `hide_cod` tag); the policy only fills the silence. Nothing is invented: a
 * policy value is absent when the retailer does not publish one, and warranty
 * stays `unknown` rather than guessed.
 *
 * Each retailer's policy is declared in its own `source.ts` next to its
 * politeness config, and `docs/retailers.md` records the page each rule came
 * from.
 */
import type { CommercialPolicy, RawProduct, WarrantyType } from "@/lib/retailers/types";

/** The payment methods the plan asks Reemco to show. */
export const PAYMENT_METHODS = ["knet", "card", "apple_pay", "tabby", "tamara", "deema", "taly", "cod"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

function orderedMethods(methods: Iterable<string>): PaymentMethod[] {
  const present = new Set(methods);
  return PAYMENT_METHODS.filter((method) => present.has(method));
}

/**
 * The store's delivery fee for this offer. A price-conditional rule (Jarir's
 * "3 KD below 20 KD, free above"; Nest's "free above 35 KD") follows the
 * offer's price, so the stored fee is the one the shopper would actually pay.
 */
function deliveryFeeFor(policy: CommercialPolicy, priceKwd: string): string | undefined {
  const threshold = policy.deliveryFeeFreeAboveKwd;
  if (threshold !== undefined && Number(priceKwd) >= Number(threshold)) return "0.000";
  return policy.deliveryFeeKwd;
}

/**
 * Fill one item's missing commercial facts from its retailer's published
 * policy. The item's own statement wins; payment methods are the union of what
 * the item accepts and what the store accepts, because a checkout method is a
 * property of the store, not of the cart line — except where the item's own
 * tags explicitly hide one (`hide_cod`, `hide_tabby`), which always wins.
 */
export function withCommercialPolicy(raw: RawProduct, policy: CommercialPolicy): RawProduct {
  const hidden = new Set(raw.paymentMethodsHidden ?? []);
  const paymentMethods = orderedMethods(
    [...(raw.paymentMethods ?? []), ...(policy.paymentMethods ?? [])].filter((method) => !hidden.has(method)),
  );
  const warrantyType: WarrantyType =
    raw.warrantyType && raw.warrantyType !== "unknown"
      ? raw.warrantyType
      : (policy.warrantyType ?? raw.warrantyType ?? "unknown");
  const deliveryFeeKwd = raw.deliveryFeeKwd ?? deliveryFeeFor(policy, raw.priceKwd);
  const deliveryEta = raw.deliveryEta ?? policy.deliveryEta;

  return {
    ...raw,
    ...(deliveryFeeKwd ? { deliveryFeeKwd } : {}),
    ...(deliveryEta ? { deliveryEta } : {}),
    ...(paymentMethods.length ? { paymentMethods } : {}),
    warrantyType,
  };
}

/** Which of the three commercial facts an offer carries, for coverage counting. */
export function commercialCoverage(raw: RawProduct): {
  delivery: boolean;
  payment: boolean;
  warranty: boolean;
} {
  return {
    delivery: Boolean(raw.deliveryFeeKwd || raw.deliveryEta),
    payment: Boolean(raw.paymentMethods && raw.paymentMethods.length > 0),
    warranty: Boolean(raw.warrantyType && raw.warrantyType !== "unknown"),
  };
}
