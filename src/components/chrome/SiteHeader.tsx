"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import HeaderMenu from "@/components/HeaderMenu";
import LocaleLink from "@/components/LocaleLink";
import LocaleToggle from "@/components/LocaleToggle";
import BrandLockup from "@/components/chrome/BrandLockup";
import HeaderSearchField from "@/components/chrome/HeaderSearchField";
import { useHydrated } from "@/components/chrome/use-hydrated";
import { shopperCopy } from "@/lib/shopper-copy";
import { type Locale } from "@/lib/i18n";
import { localeHref, stripLocalePrefix } from "@/lib/locale-url";
import { departmentBySlug } from "@/lib/departments";
import { COMPARE_ENABLED } from "@/lib/features";
import {
  departmentCopy,
  departmentHref,
  departmentLabel,
  departmentShortLabel,
  departmentText,
  isDepartmentSlug,
  TILE_DEPARTMENTS,
} from "@/lib/department-copy";
import type { Theme } from "@/lib/theme";
import { useStrings } from "@/components/StringsProvider";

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
 * Departments (plan D3): on desktop a department select sits before the field;
 * at 375 the active scope is a pill inside the field ("in Grocery ×"). Both
 * follow client-side navigation, so the scope always describes the page the
 * shopper is on.
 *
 * REEA-1847 — App Router layouts do not re-render on client navigation, so
 * the server-forwarded `x-request-path` used to freeze this header at the
 * first page loaded: the search box kept the old query, the language link
 * kept the old target, and `data-search` kept the old layout. The server
 * value is still the FIRST paint (SSR + hydration match); after hydration
 * the path/query are derived from the live address and re-derived whenever
 * `usePathname()`/`useSearchParams()` change. The language link updates
 * itself in LocaleToggle from the same live address, and the footer uses it
 * too.
 *
 * Hydration safety: the hydration render is the server props only. No clock,
 * no locale formatter and no random value is read during render.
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
  const t = useStrings();
  const shop = shopperCopy(locale);
  const queryIndex = requestPath.indexOf("?");
  const initialPath = stripLocalePrefix(
    queryIndex >= 0 ? requestPath.slice(0, queryIndex) : requestPath,
  );
  const initialParams = new URLSearchParams(
    queryIndex >= 0 ? requestPath.slice(queryIndex + 1) : "",
  );
  const initialQuery = initialParams.get("q") ?? "";

  const router = useRouter();
  const hydrated = useHydrated();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  // The router hooks are the source after hydration: they hold the route the
  // navigation is rendering, whereas `window.location` is still the OLD
  // address during that render (which made the header lag one page behind).
  // The hooks are also the re-render trigger; the server props are the first
  // paint only.
  const searchKey = searchParams?.toString() ?? "";
  const routeKey = searchKey ? `${pathname ?? ""}?${searchKey}` : pathname ?? "";
  const path = stripLocalePrefix(hydrated ? pathname ?? initialPath : initialPath);
  const query = hydrated ? searchParams?.get("q") ?? initialQuery : initialQuery;
  const initialDept =
    initialParams.get("dept") ??
    (initialPath.startsWith("/d/") ? initialPath.split("/")[2] : null);
  const liveDept = hydrated
    ? searchParams?.get("dept") ?? (path.startsWith("/d/") ? path.split("/")[2] : null)
    : initialDept;
  // The dept is validated exactly like every other surface does: "other" is
  // not a tile, so `?dept=other` must render "All departments" (it used to
  // print "in Other" over unscoped results and leave the select with a value
  // that has no option).
  const department = isDepartmentSlug(liveDept) ? departmentBySlug(liveDept ?? "") : null;

  const isHome = path === "/";
  const searchAction = localeHref(locale, "/results");
  const departmentNames = departmentCopy(locale);
  const scopedName = department ? departmentLabel(department.slug, locale) : "";
  // The chip names the department in a short form ("in Pharmacy"): the phone
  // field shares its row with the mark, the menu and the chip, so the full
  // name and the full placeholder cannot both fit (see chrome.css).
  const scopedShortName = department ? departmentShortLabel(department.slug, locale) : "";
  const scopedPlaceholder = department
    ? departmentNames.searchScoped
    : t.searchPlaceholder;
  // The field's accessible name stays explicit even though the visible hint is
  // one word: a screen reader still hears which department the search is in.
  const scopedAriaLabel = department
    ? departmentText(departmentNames.searchIn, { name: scopedName })
    : t.searchPlaceholder;
  const scopePillLabel = department
    ? departmentText(departmentNames.scopePill, { name: scopedShortName })
    : "";
  const goAllDepartments = () => {
    router.push(localeHref(locale, query ? `/results?q=${encodeURIComponent(query)}` : "/"));
  };

  return (
    <header className="sc-header" role="banner" data-search={isHome ? "false" : "true"}>
      <div className="sc-header-inner">
        <BrandLockup locale={locale} wordmark={t.wordmark} aria={t.brandHomeAria} />
        <nav className="sc-nav" aria-label={t.primaryNav}>
          <LocaleLink href="/#departments">{t.navCategories}</LocaleLink>
          <details className="sc-dept-nav">
            <summary>{t.navDepartments}</summary>
            <ul>
              {TILE_DEPARTMENTS.map((entry) => (
                <li key={entry.slug}>
                  <LocaleLink href={departmentHref(entry.slug)}>
                    {departmentLabel(entry.slug, locale)}
                  </LocaleLink>
                </li>
              ))}
            </ul>
          </details>
          <LocaleLink href="/price-drops" className="sc-deals">
            {t.navDeals}
          </LocaleLink>
          <LocaleLink href="/wishlist">{shop.navWishlist}</LocaleLink>
          {COMPARE_ENABLED ? <LocaleLink href="/compare">{shop.navCompare}</LocaleLink> : null}
        </nav>
        {!isHome ? (
          <form className="sc-search" role="search" action={searchAction} method="get">
            <label className="sr-only" htmlFor="header-dept">
              {departmentNames.scopeLabel}
            </label>
            {/* The scope select is a real form field: the search submits the
                current q together with the chosen dept, so a keyboard user's
                ArrowDown never navigates on its own (WCAG 3.2.2). The key
                resets the field to the live route's scope after navigation. */}
            <select
              key={`dept-${routeKey}`}
              id="header-dept"
              name="dept"
              className="sc-dept-select"
              defaultValue={department?.slug ?? ""}
            >
              <option value="">{departmentNames.allDepartments}</option>
              {TILE_DEPARTMENTS.map((entry) => (
                <option key={entry.slug} value={entry.slug}>
                  {departmentLabel(entry.slug, locale)}
                </option>
              ))}
            </select>
            {/* The active scope, as a chip that clears it (the select above is
                hidden below 1024). It names the department in its short form
                and keeps a 44px target; the label ellipsizes inside the chip
                if it ever outgrows the row. */}
            {department ? (
              <button
                type="button"
                className="sc-scope-pill"
                onClick={goAllDepartments}
                aria-label={`${scopePillLabel} — ${departmentNames.allDepartments}`}
              >
                <bdi>{scopePillLabel}</bdi>
                <span aria-hidden className="sc-scope-pill-x">
                  ×
                </span>
              </button>
            ) : null}
            <button type="submit" className="sc-search-submit" aria-label={t.searchButton}>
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
            </button>
            <HeaderSearchField
              key={routeKey}
              locale={locale}
              id="header-q"
              defaultValue={query || undefined}
              placeholder={scopedPlaceholder}
              ariaLabel={scopedAriaLabel}
            />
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
