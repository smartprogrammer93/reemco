"use client";

import { CompareButton, CompareLink, SaveButton } from "@/components/ds";
import { shopperCopy } from "@/lib/shopper-copy";
import type { SavedProduct } from "@/lib/shopper-list";
import type { Locale } from "@/lib/i18n";

/**
 * The PDP's own-list actions: save the product, put it in the compare table,
 * and — once anything is in the table — jump to it.
 *
 * Kept out of ProductHero so the comparison page and the buybox share the same
 * three design-system controls instead of growing a second set. The payload is
 * the same `SavedProduct` a shelf card writes, so a product saved here appears
 * on the wishlist with the identical card anatomy.
 */
export default function PdpActions({ locale, item }: { locale: Locale; item: SavedProduct }) {
  const t = shopperCopy(locale);
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t.listsAria}>
      <SaveButton locale={locale} item={item} variant="inline" />
      <CompareButton locale={locale} item={item} />
      <CompareLink locale={locale} />
    </div>
  );
}
