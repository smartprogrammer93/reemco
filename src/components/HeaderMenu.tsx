"use client";

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import LocaleLink from "@/components/LocaleLink";
import LocaleToggle from "@/components/LocaleToggle";
import { clientLocale, getStrings, type Locale } from "@/lib/i18n";

/**
 * REEA-1357 (Mizan §3.2 / REEA-1287) — the global header's menu control.
 *
 * The old 220x200 popover was rejected by the REEA-1343 visual sign-off: it
 * was a plain `<nav>`, had no dialog semantics, no scrim and no focus trap,
 * and it listed only four destinations. This is now a real full-height modal
 * `<dialog>` in the top layer:
 *
 *  - `role="dialog"` + `aria-modal="true"`, labelled by its own title;
 *  - native `showModal()` gives the scrim (::backdrop), makes the rest of the
 *    document inert, traps Tab inside the dialog and restores focus to the
 *    trigger on close — plus an explicit Tab wrap and focus restore here so
 *    the behaviour is provable in non-native/jsdom runs too;
 *  - Escape closes it (native `cancel`/`close` and the explicit key handler);
 *  - the destination list is complete: Compare, Categories, How we compare,
 *    About, Privacy, Contact and the language switch.
 *
 * Hydration contract: locale and the language-switch href are SERVER props
 * (layout resolves both from the request); nothing here reads the clock,
 * Math.random() or a locale-dependent formatter during render.
 */
type HeaderMenuProps = {
  locale?: Locale;
  /** Server-built target for the other locale (LocaleToggle in the dialog). */
  switchHref?: string;
};

export default function HeaderMenu({ locale, switchHref }: HeaderMenuProps) {
  const loc = locale ?? clientLocale();
  const t = getStrings(loc);
  const [open, setOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  const restoreFocus = () => {
    const back = returnFocusRef.current ?? triggerRef.current;
    back?.focus();
  };

  // Open/close the native modal dialog from the React state. `showModal()`
  // is what provides the top layer + inert background + native focus trap;
  // the attribute fallback keeps unit runs (and any engine without the
  // method) on the same visible/closed contract.
  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open) {
      returnFocusRef.current = (document.activeElement as HTMLElement | null) ?? triggerRef.current;
      if (!el.open) {
        if (typeof el.showModal === "function") el.showModal();
        else el.setAttribute("open", "");
      }
      el.querySelector<HTMLElement>(".rc-menu-dialog-close")?.focus();
    } else if (el.open) {
      if (typeof el.close === "function") el.close();
      else el.removeAttribute("open");
      restoreFocus();
    }
  }, [open]);

  // Scroll lock: the drawer is full height, so the page behind must not move.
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
      // Close through React state so the trigger's aria-expanded stays in
      // sync even where the native cancel event is not implemented.
      e.preventDefault();
      closeMenu();
      return;
    }
    if (e.key !== "Tab") return;
    // Explicit wrap: native modal dialogs already cycle, but the trap is an
    // acceptance criterion, so it is enforced here too.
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
    { href: "/results", label: t.navCompare },
    // REEA-1647 — the price-drop listing is a header navigation destination,
    // not a query-shaped alias; the old menu had no path to it.
    { href: "/price-drops", label: t.homeAllDrops },
    { href: "/#categories", label: t.navCategories },
    { href: "/about", label: t.menuHowCompare },
    { href: "/about", label: t.footerAbout },
    { href: "/privacy", label: t.footerPrivacy },
    { href: "/contact", label: t.footerContact },
  ];

  return (
    <div className="rc-menu">
      <button
        ref={triggerRef}
        type="button"
        className="rc-icon-btn rc-menu-btn focusable"
        aria-label={open ? t.menuClose : t.menuLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls="rc-menu-dialog"
        onClick={() => setOpen((v) => !v)}
      >
        <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden>
          <path d="M4 7h16M4 12h16M4 17h16" />
        </svg>
      </button>
      <dialog
        id="rc-menu-dialog"
        ref={dialogRef}
        className="rc-menu-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="rc-menu-dialog-title"
        onKeyDown={onDialogKeyDown}
        onClose={() => {
          setOpen(false);
          restoreFocus();
        }}
      >
        <div className="rc-menu-dialog-head">
          <span id="rc-menu-dialog-title" className="rc-menu-dialog-title">
            {t.menuLabel}
          </span>
          <button
            type="button"
            className="rc-icon-btn rc-menu-dialog-close focusable"
            aria-label={t.menuClose}
            onClick={closeMenu}
          >
            <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden>
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
        <nav className="rc-menu-dialog-nav" aria-label={t.primaryNav}>
          {links.map((l) => (
            <LocaleLink key={`${l.href}-${l.label}`} href={l.href} onClick={closeMenu}>
              {l.label}
            </LocaleLink>
          ))}
        </nav>
        <div className="rc-menu-dialog-lang">
          <span className="rc-menu-dialog-lang-label">{t.colophonLanguage}</span>
          <LocaleToggle locale={loc} switchHref={switchHref} />
        </div>
      </dialog>
    </div>
  );
}
