"use client";

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import LocaleLink from "@/components/LocaleLink";
import LocaleToggle from "@/components/LocaleToggle";
import ThemeToggle from "@/components/ThemeToggle";
import { type Locale } from "@/lib/i18n";
import { clientLocale } from "@/lib/locale-pref";
import { shopperCopy } from "@/lib/shopper-copy";
import { COMPARE_ENABLED } from "@/lib/features";
import {
  departmentHref,
  departmentLabel,
  TILE_DEPARTMENTS,
} from "@/lib/department-copy";
import type { Theme } from "@/lib/theme";
import { useStrings } from "@/components/StringsProvider";

/**
 * The mobile menu control. Chrome v2 shows it below 1024 only; the desktop
 * header carries the inline nav instead, so there is no hamburger there.
 *
 * It is a real full-height modal `<dialog>`:
 *  - `role="dialog"` + `aria-modal="true"`, labelled by its own title;
 *  - native `showModal()` gives the scrim (::backdrop), makes the rest of the
 *    document inert, traps Tab inside the dialog and restores focus to the
 *    trigger on close — plus an explicit Tab wrap and focus restore here;
 *  - Escape closes it;
 *  - the destination list is the v2 menu: Categories, Deals, Price drops,
 *    About, How we compare, Contact, Privacy, then the language switch and
 *    the theme toggle.
 *
 * Hydration contract: locale, the language-switch href and the stored theme
 * are SERVER props; nothing here reads the clock, Math.random() or a
 * locale-dependent formatter during render.
 */
type HeaderMenuProps = {
  locale?: Locale;
  /** Server-built target for the other locale. */
  switchHref?: string;
  /** Server-resolved stored theme, so the toggle paints the right state. */
  initialTheme?: Theme | null;
};

export default function HeaderMenu({ locale, switchHref, initialTheme = null }: HeaderMenuProps) {
  const loc = locale ?? clientLocale();
  const t = useStrings();
  const [open, setOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  const restoreFocus = () => {
    const back = returnFocusRef.current ?? triggerRef.current;
    back?.focus();
  };

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open) {
      returnFocusRef.current = (document.activeElement as HTMLElement | null) ?? triggerRef.current;
      if (!el.open) {
        if (typeof el.showModal === "function") el.showModal();
        else el.setAttribute("open", "");
      }
      el.querySelector<HTMLElement>(".sc-menu-dialog-close")?.focus();
    } else if (el.open) {
      if (typeof el.close === "function") el.close();
      else el.removeAttribute("open");
      restoreFocus();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open]);

  const closeMenu = () => setOpen(false);

  const onDialogKeyDown = (e: ReactKeyboardEvent<HTMLDialogElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      closeMenu();
      return;
    }
    if (e.key !== "Tab") return;
    const el = dialogRef.current;
    if (!el) return;
    const focusables = Array.from(
      el.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    );
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const links = [
    { href: "/#departments", label: t.navCategories },
    { href: "/price-drops", label: t.navDeals },
    { href: "/wishlist", label: shopperCopy(loc).navWishlist },
    ...(COMPARE_ENABLED ? [{ href: "/compare", label: shopperCopy(loc).navCompare }] : []),
    { href: "/about", label: t.menuHowCompare },
    { href: "/about", label: t.footerAbout },
    { href: "/contact", label: t.footerContact },
    { href: "/privacy", label: t.footerPrivacy },
  ];

  return (
    <div className="sc-menu">
      <button
        ref={triggerRef}
        type="button"
        className="sc-menu-btn focusable"
        aria-label={open ? t.menuClose : t.menuLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls="rc-menu-dialog"
        onClick={() => setOpen((v) => !v)}
      >
        <svg width={22} height={22} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
          <path d="M4 7h16M4 12h16M4 17h16" />
        </svg>
      </button>
      <dialog
        id="rc-menu-dialog"
        ref={dialogRef}
        className="sc-menu-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="rc-menu-dialog-title"
        onKeyDown={onDialogKeyDown}
        onClose={() => {
          setOpen(false);
          restoreFocus();
        }}
      >
        <div className="sc-menu-dialog-head">
          <span id="rc-menu-dialog-title" className="sc-menu-dialog-title">
            {t.menuLabel}
          </span>
          <button
            type="button"
            className="sc-menu-btn sc-menu-dialog-close focusable"
            aria-label={t.menuClose}
            onClick={closeMenu}
          >
            <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
        <nav className="sc-menu-dialog-nav" aria-label={t.primaryNav}>
          {links.map((l) => (
            <LocaleLink key={`${l.href}-${l.label}`} href={l.href} onClick={closeMenu}>
              {l.label}
            </LocaleLink>
          ))}
          <span className="sc-menu-dialog-section">{t.navDepartments}</span>
          {TILE_DEPARTMENTS.map((entry) => (
            <LocaleLink
              key={entry.slug}
              href={departmentHref(entry.slug)}
              onClick={closeMenu}
            >
              {departmentLabel(entry.slug, loc)}
            </LocaleLink>
          ))}
        </nav>
        <div className="sc-menu-dialog-settings">
          <div className="sc-menu-dialog-setting">
            <span className="sc-menu-dialog-label">{t.colophonLanguage}</span>
            <LocaleToggle locale={loc} switchHref={switchHref} variant="text" className="sc-lang" />
          </div>
          <div className="sc-menu-dialog-setting">
            <span className="sc-menu-dialog-label">{t.themeLabel}</span>
            <ThemeToggle locale={loc} initialTheme={initialTheme} />
          </div>
        </div>
      </dialog>
    </div>
  );
}
