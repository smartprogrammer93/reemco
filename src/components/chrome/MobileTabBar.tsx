"use client";

import { useEffect, useState, type MouseEvent } from "react";
import { usePathname } from "next/navigation";
import LocaleLink from "@/components/LocaleLink";
import { type Locale } from "@/lib/i18n";
import { useShopperLists } from "@/components/shopper/useShopperLists";
import { shopperCopy } from "@/lib/shopper-copy";
import { stripLocalePrefix } from "@/lib/locale-url";
import { useStrings } from "@/components/StringsProvider";

/**
 * The phone tab bar (plan D3.3): Home, Departments, Search and Saved, fixed to
 * the bottom edge below 768 px, mirrored by the document direction and padded
 * for the iOS home indicator.
 *
 *  - The active tab is marked with `aria-current="page"` and a brand rule.
 *  - Search focuses the page's search field (the hero field on Home, the
 *    header field everywhere else) and falls back to /results without JS.
 *  - It hides while a modal (the filter sheet or the menu dialog) is open —
 *    those cover the whole screen — and while the on-screen keyboard is up, so
 *    it never sits on top of the field a shopper is typing in.
 *
 * Hydration safety: the active tab comes from `usePathname()`, which the
 * server also resolves, so the first paint and the client render agree. The
 * keyboard/visibility state is only set from an effect, never during render.
 */
export default function MobileTabBar({ locale }: { locale: Locale }) {
  const t = useStrings();
  const shop = shopperCopy(locale);
  const pathname = usePathname();
  const path = stripLocalePrefix(pathname ?? "/");
  const [hidden, setHidden] = useState(false);
  // The hash is read in an effect, never during render: SSR and the first
  // client paint both start at "", so the active tab cannot disagree.
  const [hash, setHash] = useState("");
  const { lists } = useShopperLists();
  const savedCount = lists.wishlist.length;

  useEffect(() => {
    const updateHash = () => setHash(window.location.hash);
    updateHash();
    window.addEventListener("hashchange", updateHash);
    return () => window.removeEventListener("hashchange", updateHash);
  }, []);

  useEffect(() => {
    const viewport = window.visualViewport;
    const editing = () => {
      const el = document.activeElement as HTMLElement | null;
      return !!el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
    };
    const update = () => {
      // An on-screen keyboard shrinks the visual viewport far more than a
      // browser toolbar does; either signal keeps the bar off the field.
      const shrunk = viewport ? window.innerHeight - viewport.height > 120 : false;
      setHidden(editing() || shrunk);
    };
    update();
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", update);
    viewport?.addEventListener("resize", update);
    viewport?.addEventListener("scroll", update);
    return () => {
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", update);
      viewport?.removeEventListener("resize", update);
      viewport?.removeEventListener("scroll", update);
    };
  }, []);

  const active = {
    home: path === "/" && hash !== "#departments",
    departments: path === "/d" || path.startsWith("/d/") || (path === "/" && hash === "#departments"),
    search: path === "/results" || path === "/search" || path.startsWith("/results/") || path.startsWith("/search/"),
    saved: path === "/wishlist" || path.startsWith("/wishlist/"),
  };

  const focusSearch = (event: MouseEvent<HTMLAnchorElement>) => {
    const field = document.querySelector<HTMLInputElement>('input[type="search"]');
    if (!field) return; // no field on this page: the link to /results stands.
    event.preventDefault();
    field.focus();
    field.select();
  };

  const tabs = [
    { key: "home" as const, href: "/", label: shop.navHome, icon: <path d="M4 11.5 12 4l8 7.5V20a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1z" /> },
    {
      key: "departments" as const,
      href: "/#departments",
      label: t.navDepartments,
      icon: (
        <>
          <rect x="4" y="4" width="7" height="7" rx="1.5" />
          <rect x="13" y="4" width="7" height="7" rx="1.5" />
          <rect x="4" y="13" width="7" height="7" rx="1.5" />
          <rect x="13" y="13" width="7" height="7" rx="1.5" />
        </>
      ),
    },
    {
      key: "search" as const,
      href: "/results",
      label: t.searchButton,
      icon: (
        <>
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.6-3.6" />
        </>
      ),
    },
    {
      key: "saved" as const,
      href: "/wishlist",
      label: shop.navSaved,
      icon: <path d="M12 20s-7-4.4-7-9.3A3.9 3.9 0 0 1 12 8a3.9 3.9 0 0 1 7 2.7C19 15.6 12 20 12 20z" />,
    },
  ];

  return (
    <nav
      className="rc-tabbar"
      aria-label={shop.tabBarLabel}
      data-hidden={hidden ? "true" : undefined}
    >
      {tabs.map((tab) => (
        <LocaleLink
          key={tab.key}
          href={tab.href}
          className="rc-tabbar-item"
          aria-current={active[tab.key] ? "page" : undefined}
          aria-label={tab.key === "saved" && savedCount > 0 ? `${shop.navSaved} (${savedCount})` : undefined}
          onClick={tab.key === "search" ? focusSearch : undefined}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.8}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            focusable="false"
          >
            {tab.icon}
          </svg>
          <span>{tab.label}</span>
          {tab.key === "saved" && savedCount > 0 ? (
            <span
              aria-hidden
              className="numeric absolute start-[calc(50%+5px)] top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-brand-600 px-1 text-[10px] font-bold text-white"
            >
              {savedCount > 99 ? "99+" : savedCount}
            </span>
          ) : null}
        </LocaleLink>
      ))}
    </nav>
  );
}
