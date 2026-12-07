import HeaderMenu from "@/components/HeaderMenu";
import LocaleLink from "@/components/LocaleLink";
import LocaleToggle from "@/components/LocaleToggle";
import BrandLockup from "@/components/chrome/BrandLockup";
import { shopperCopy } from "@/lib/shopper-copy";
import { getStrings, type Locale } from "@/lib/i18n";
import { localeHref, stripLocalePrefix } from "@/lib/locale-url";
import type { Theme } from "@/lib/theme";

/**
 * Brand and chrome v2 — the site header.
 *
 * Desktop is one 72px row on the 1200px content grid: lockup, Categories and
 * Deals, the search field pushed right, and a text language switch. The theme
 * toggle lives in the footer and the mobile menu, and the hamburger is
 * mobile-only (>=1024 shows the inline nav instead).
 *
 * Home carries its search in the hero, so the header omits the field there;
 * every other page gets the field, and on Results the header stays sticky.
 *
 * Hydration safety: the path, the query echo and the locale come from the
 * request (`x-request-path`, resolved server-side), never from a client
 * render.
 */
export default function SiteHeader({
  locale,
  theme,
  switchHref,
  requestPath,
}: {
  locale: Locale;
  theme: Theme | null;
  switchHref: string;
  /** Server-forwarded request path, query included. */
  requestPath: string;
}) {
  const t = getStrings(locale);
  const shop = shopperCopy(locale);
  const queryIndex = requestPath.indexOf("?");
  const path = stripLocalePrefix(queryIndex >= 0 ? requestPath.slice(0, queryIndex) : requestPath);
  const isHome = path === "/";
  const params = new URLSearchParams(queryIndex >= 0 ? requestPath.slice(queryIndex + 1) : "");
  const query = params.get("q") ?? "";
  const searchAction = localeHref(locale, "/results");

  return (
    <header className="sc-header" role="banner" data-search={isHome ? "false" : "true"}>
      <div className="sc-header-inner">
        <BrandLockup locale={locale} />
        <nav className="sc-nav" aria-label={t.primaryNav}>
          <LocaleLink href="/#categories">{t.navCategories}</LocaleLink>
          <LocaleLink href="/price-drops" className="sc-deals">
            {t.navDeals}
          </LocaleLink>
          <LocaleLink href="/wishlist">{shop.navWishlist}</LocaleLink>
          <LocaleLink href="/compare">{shop.navCompare}</LocaleLink>
        </nav>
        {!isHome ? (
          <form className="sc-search" role="search" action={searchAction} method="get">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.6-3.6" />
            </svg>
            <input
              type="search"
              name="q"
              defaultValue={query || undefined}
              placeholder={t.searchPlaceholder}
              aria-label={t.searchLabel}
              autoComplete="off"
            />
            <button type="submit" className="sr-only">
              {t.searchButton}
            </button>
          </form>
        ) : null}
        <div className="sc-utils">
          <LocaleToggle locale={locale} switchHref={switchHref} variant="text" className="sc-lang" />
          <HeaderMenu locale={locale} switchHref={switchHref} initialTheme={theme} />
        </div>
      </div>
    </header>
  );
}
