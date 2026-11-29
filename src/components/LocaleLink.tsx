"use client";

import Link from "next/link";
import { createContext, useContext, type ComponentProps, type ReactNode } from "react";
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
 */
export default function LocaleLink({ href, ...rest }: LinkProps) {
  const locale = useContext(LocaleContext);
  const localized = typeof href === "string" ? localeHref(locale, href) : href;
  return <Link href={localized} {...rest} />;
}
