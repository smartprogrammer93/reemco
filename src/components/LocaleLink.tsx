"use client";

import Link from "next/link";
import { createContext, useContext, type ComponentProps, type ReactNode } from "react";
import { resolveLinkPrefetch } from "@/lib/live-fanout-routes";
import type { Locale } from "@/lib/i18n";
import { localeHref } from "@/lib/locale-url";

/**
 * REEA-1321 — locale-scoped internal navigation.
 *
 * The root layout renders this provider with the server-resolved locale, so
 * every `LocaleLink` in the document (header, footer, results cards, PDP,
 * category shelves, the 404 page) prefixes its href with `/ar` when the
 * document is Arabic. That is the "zero locale-loss navigations" metric: an
 * internal link cannot silently fall back to the cookie locale, because the
 * prefix is baked into the served HTML — no JS required.
 *
 * The provider is a Client Component so client components deeper in the tree
 * (ResultsClient, ProductHero, HeaderMenu, …) resolve the same locale the
 * server rendered with; during SSR and hydration the context value is the
 * server prop, so the first paint already carries the prefixed href.
 *
 * Default value is "en": a component rendered without the provider (unit
 * tests, error boundaries) keeps the bare URLs it had before this change.
 */
const LocaleContext = createContext<Locale>("en");

export function LocaleProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  return <LocaleContext.Provider value={locale}>{children}</LocaleContext.Provider>;
}

/** The document locale for client components that must build a URL themselves. */
export function useDocumentLocale(): Locale {
  return useContext(LocaleContext);
}

type LinkProps = ComponentProps<typeof Link>;

/**
 * A `next/link` that keeps the shopper inside the current locale. Hrefs that
 * are external, protocol-relative, or already `/ar`-prefixed are untouched
 * (see localeHref), so a caller may still pass an absolute URL.
 *
 * REEA-1843 — a live-fan-out route (`/results`, `/search`, `/product/…`,
 * `/price-drops`, `/c/…`) is never prefetched unless the caller explicitly
 * asks for it. Prefetching one starts a full server render that the shopper
 * may never open, and the streamed RSC response stays open until that render
 * finishes (~40 s measured under load), so a handful of viewport prefetches
 * kept `/`, `/ar` and `/price-drops` from ever reaching network idle. Cheap
 * catalogue routes still prefetch, so their navigation stays instant.
 */
export default function LocaleLink({ href, prefetch, ...rest }: LinkProps) {
  const locale = useContext(LocaleContext);
  const localized = typeof href === "string" ? localeHref(locale, href) : href;
  return (
    <Link
      href={localized}
      prefetch={resolveLinkPrefetch(prefetch, typeof localized === "string" ? localized : null)}
      {...rest}
    />
  );
}
