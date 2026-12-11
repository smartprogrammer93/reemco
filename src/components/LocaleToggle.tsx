"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useHydrated } from "@/components/chrome/use-hydrated";
import { type Locale } from "@/lib/i18n";
import { fill } from "@/lib/fill";
import { LOCALE_COOKIE, rememberLocale } from "@/lib/locale-pref";
import { localeSwitchHref, localeSwitchCookieValue } from "@/lib/locale-url";
import { useStrings } from "@/components/StringsProvider";

/**
 * REEA-279 / REEA-1069 / REEA-1321 — the global language switch.
 *
 * REEA-1321 changed the contract: locale is a URL prefix, so this is now a
 * real `<a href>` to the same page in the other locale, not a cookie button.
 * The href is built on the server (layout) from the address the proxy
 * forwarded, so it is correct in the served HTML with JS disabled and carries
 * `q`/`market`/`stock`/`page` unchanged.
 *
 * REEA-1847 — the header and footer live in the root layout, which does not
 * re-render on client navigation. The server href is therefore only the first
 * paint: after hydration the target is re-derived from the live address, and
 * `usePathname()`/`useSearchParams()` re-render this link when the route or
 * query changes, so the language switch always points at the page the
 * shopper is actually on.
 *
 * Chrome v2 uses the text variant in the header and footer (no globe icon,
 * no box), which is the design's language switch.
 *
 * Security (REEA-1321 §8): the target is always a same-origin path produced
 * by localeSwitchHref (whitelisted `en|ar` + a normalized path), never a
 * reflected origin — no open redirect.
 */
export default function LocaleToggle({
  locale,
  switchHref,
  variant = "icon",
  className,
}: {
  locale: Locale;
  /** Server-built target for the other locale; "/" fallback outside a request. */
  switchHref?: string;
  variant?: "icon" | "text";
  className?: string;
}) {
  const t = useStrings();
  const next = localeSwitchCookieValue(locale);
  const hydrated = useHydrated();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  // The router hooks are both the trigger and the source after hydration;
  // `localeSwitchHref` adds/strips the `/ar` prefix from the target locale, so
  // a rewritten path still yields the right other-locale address.
  const searchKey = searchParams?.toString() ?? "";
  const routeKey = searchKey ? `${pathname ?? ""}?${searchKey}` : pathname ?? "";
  const href = hydrated
    ? localeSwitchHref(locale, routeKey)
    : switchHref ?? localeSwitchHref(locale, routeKey);
  const label = fill(t.toggleAriaTo, { lang: t.toggleLabel });
  const classes = [variant === "icon" ? "rc-lang-btn" : "sc-lang", className]
    .filter(Boolean)
    .join(" ");
  return (
    <a
      href={href}
      hrefLang={next}
      aria-label={label}
      className={classes}
      data-locale-cookie={LOCALE_COOKIE}
      data-locale-target={next}
      onClick={(e) => {
        // Preference cookie first: the URL decides this navigation, but the
        // cookie keeps a later bare-URL visit in the chosen language.
        rememberLocale(next);
        if (typeof window === "undefined") return;
        // Recompute from the LIVE address so the switch always preserves the
        // current query (q/market/stock/page) even after client navigation.
        const live = localeSwitchHref(locale, window.location.pathname + window.location.search);
        if (live !== href) {
          e.preventDefault();
          window.location.assign(live);
        }
      }}
    >
      {variant === "icon" ? (
        <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} aria-hidden>
          <circle cx="12" cy="12" r="9" />
          <path d="M3 12h18M12 3c2.5 3 2.5 15 0 18M12 3c-2.5 3-2.5 15 0 18" />
        </svg>
      ) : null}
      <span lang={next}>{t.toggleLabel}</span>
    </a>
  );
}
