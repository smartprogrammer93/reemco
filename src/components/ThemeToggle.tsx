"use client";

import { useEffect, useState } from "react";
import { type Locale } from "@/lib/i18n";
import { fill } from "@/lib/fill";
import { nextTheme, rememberTheme, type Theme } from "@/lib/theme";
import { useStrings } from "@/components/StringsProvider";

/**
 * REEA-1159 — the light/dark control.
 *
 * Chrome v2 puts it in the footer and the mobile menu, never in the desktop
 * header. The icon variant is the compact 44px control for the menu; the
 * footer variant carries the visible label ("Dark mode" / "الوضع الداكن")
 * that flips to "Light mode" when pressed, with `aria-pressed` as the state.
 *
 * Hydration contract: `initialTheme` is the SERVER's cookie read, passed down
 * by the layout. With a stored choice the first paint already carries
 * <html data-theme="…"> from the server, so nothing flips after hydration.
 * With no stored choice the attribute is absent and the shipped dark rules
 * follow the OS; the OS value is read in an effect AFTER mount (never during
 * render), so SSR and the first hydration pass agree exactly and there is no
 * React #418. No Date.now(), Math.random() or locale-dependent formatting.
 */
export default function ThemeToggle({
  locale,
  initialTheme,
  variant = "icon",
}: {
  locale: Locale;
  initialTheme: Theme | null;
  variant?: "icon" | "footer";
}) {
  const t = useStrings();
  // The explicit choice from the server cookie; null = "follow the OS".
  const [chosen, setChosen] = useState<Theme | null>(initialTheme);
  // Resolved after mount only: during render it stays null on both sides.
  const [systemDark, setSystemDark] = useState<boolean | null>(null);

  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mq) return;
    const sync = () => setSystemDark(mq.matches);
    sync();
    // Keep the announced state honest if the OS preference changes while the
    // shopper is on the page and has not stored an explicit choice.
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  const isDark = chosen ? chosen === "dark" : systemDark === true;
  const actionHint = fill(t.themeToggleTo, {
    theme: isDark ? t.themeLight : t.themeDark,
  });

  const toggle = () => {
    const next = nextTheme(isDark ? "dark" : "light");
    setChosen(next);
    // The explicit choice overrides the OS from this click on: set the same
    // attribute the server writes from the cookie, so the whole page repaints
    // in one action (no reload), and persist it for the next page/reload.
    document.documentElement.dataset.theme = next;
    rememberTheme(next);
  };

  const glyph = isDark ? (
    <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" aria-hidden>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </svg>
  ) : (
    <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a7 7 0 0 0 11 11Z" />
    </svg>
  );

  if (variant === "footer") {
    return (
      <button
        type="button"
        className="sc-theme focusable"
        aria-label={t.themeLabel}
        aria-pressed={isDark}
        title={actionHint}
        onClick={toggle}
        data-theme-cookie="rc_theme"
      >
        {glyph}
        <span>{isDark ? t.themeLightLabel : t.themeLabel}</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      className="rc-icon-btn rc-theme-btn focusable"
      aria-label={t.themeLabel}
      aria-pressed={isDark}
      title={actionHint}
      onClick={toggle}
      data-theme-cookie="rc_theme"
    >
      {/* Sun = "currently dark, switch to light"; moon = the opposite. The
          glyph is decorative; the state lives in aria-pressed. */}
      {isDark ? (
        <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" aria-hidden>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
        </svg>
      ) : (
        <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a7 7 0 0 0 11 11Z" />
        </svg>
      )}
    </button>
  );
}
