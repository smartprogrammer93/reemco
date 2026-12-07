"use client";

import { shopperCopy } from "@/lib/shopper-copy";
import type { Locale } from "@/lib/i18n";

/** The offline shell's one interactive control: reload the page you wanted. */
export default function OfflineRetry({ locale }: { locale: Locale }) {
  const t = shopperCopy(locale);
  return (
    <button
      type="button"
      onClick={() => window.location.reload()}
      className="inline-flex min-h-11 items-center justify-center rounded-md bg-primary px-5 text-[13px] font-semibold text-on-primary hover:bg-primary-hover"
    >
      {t.offlineRetry}
    </button>
  );
}
