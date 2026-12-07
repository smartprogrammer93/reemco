import type { Metadata } from "next";
import OfflineRetry from "@/components/shopper/OfflineRetry";
import { resolveRequestLocale } from "@/lib/i18n-server";
import { shopperCopy } from "@/lib/shopper-copy";
import { localeAlternates } from "@/lib/locale-url";
import { siteOrigin } from "@/lib/site-origin";
import "../globals.css";

/**
 * `/offline` — the shell the service worker falls back to when a page was never
 * cached and the network is gone. The last results the shopper opened are served
 * before this, so this screen only appears for a page they have not visited.
 */
export async function generateMetadata(): Promise<Metadata> {
  const locale = await resolveRequestLocale();
  const t = shopperCopy(locale);
  const alternates = localeAlternates({ locale, origin: siteOrigin(), path: "/offline" });
  return {
    title: `${t.offlineTitle} — Reemco`,
    description: t.offlineBody,
    alternates: { canonical: alternates.canonical, languages: alternates.languages },
    robots: { index: false, follow: true },
  };
}

export default async function OfflinePage() {
  const locale = await resolveRequestLocale();
  const t = shopperCopy(locale);
  return (
    <div className="mx-auto flex w-full max-w-[640px] flex-col items-center gap-4 px-4 py-16 text-center">
      <span className="flex h-[120px] w-[120px] items-center justify-center rounded-[30px] bg-canvas">
        <svg width={72} height={72} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" className="text-ink-subtle" aria-hidden>
          <path d="M3 3l18 18" />
          <path d="M8.5 16.5a5 5 0 0 1 7 0" />
          <path d="M5 13a10 10 0 0 1 3.2-1.8M19 13a10 10 0 0 0-3.6-1.9" />
          <path d="M2 9.5a15 15 0 0 1 4-2.4M22 9.5a15 15 0 0 0-7-3.2" />
          <circle cx="12" cy="20" r="1" />
        </svg>
      </span>
      <h1 className="text-[24px] font-semibold leading-[1.25] text-ink">{t.offlineTitle}</h1>
      <p className="max-w-[36ch] text-[13.5px] leading-[1.55] text-ink-muted">{t.offlineBody}</p>
      <div className="flex flex-wrap items-center justify-center gap-3">
        <OfflineRetry locale={locale} />
        <a
          href={locale === "ar" ? "/ar" : "/"}
          className="inline-flex min-h-11 items-center justify-center rounded-md border border-line-strong bg-surface px-5 text-[13px] font-semibold text-ink hover:border-primary hover:text-primary"
        >
          {t.offlineHome}
        </a>
      </div>
    </div>
  );
}
