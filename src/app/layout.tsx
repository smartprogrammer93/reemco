import type { Metadata } from "next";
import { IBM_Plex_Mono, IBM_Plex_Sans, IBM_Plex_Sans_Arabic } from "next/font/google";
import { headers } from "next/headers";
// REEA-1395 — the app stylesheet is a build-emitted, content-hashed static
// asset (`/_next/static/chunks/<hash>.css`, served `immutable`), referenced by
// a `<link>` in the document instead of an inline `<style>` body. It is
// imported by the route entry modules (page.tsx / loading.tsx / error.tsx /
// not-found.tsx) AFTER `surfaces.css` where that sheet applies, so the emitted
// link order keeps the pre-1395 cascade (surfaces before globals). The root
// layout deliberately does NOT import it: a layout import would emit globals
// first and let three surfaces/globals selectors resolve differently.
import LocaleLink, { LocaleProvider } from "@/components/LocaleLink";
import HeaderMenu from "@/components/HeaderMenu";
import FooterNav from "@/components/FooterNav";
import LocaleToggle from "@/components/LocaleToggle";
import ThemeToggle from "@/components/ThemeToggle";
import { getStrings, localeDir } from "@/lib/i18n";
import { resolveRequestLocale } from "@/lib/i18n-server";
import { localeSwitchHref, normalizeRequestPath } from "@/lib/locale-url";
import { resolveRequestTheme } from "@/lib/theme-server";

/* REEA-1292 (Mizan spec §2.3) — IBM Plex is the bilingual superfamily:
 * Plex Sans for EN, Plex Sans Arabic (a designed AR scale, not a substituted
 * fallback), Plex Mono for provenance/meta. next/font self-hosts the woff2 at
 * build time, so there is no runtime Google Fonts request and the served
 * stylesheet keeps one font path. */
const plexSans = IBM_Plex_Sans({
  variable: "--font-plex-sans",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  display: "swap",
});

const plexArabic = IBM_Plex_Sans_Arabic({
  variable: "--font-plex-arabic",
  subsets: ["arabic"],
  weight: ["400", "500", "600", "700"],
  display: "swap",
});

const plexMono = IBM_Plex_Mono({
  variable: "--font-plex-mono",
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "Reemco Price Compare",
  description: "Prices, coupons and stock, compared honestly across retailers.",
  other: { referrer: "strict-origin-when-cross-origin" },
};

/**
 * REEA-1357 — the header wordmark's size is a breakpoint token owned by the
 * stylesheet (22px at 375, 24px at 1280). A `size` prop still lets callers
 * outside the header (the footer colophon) pin an explicit value; when it is
 * omitted the inline style is omitted too, so the CSS media query is not
 * overridden by a constant inline font-size.
 */
export function Wordmark({ size }: { size?: number }) {
  return (
    <span className="rc-wordmark lat" style={size ? { fontSize: size } : undefined}>
      {/* Mizan §2.6 — symmetric balance-beam glyph; never mirrored in RTL. */}
      <svg className="rc-beam" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden>
        <path d="M3 6h18M12 6v12M8 18h8M3 6v2M21 6v2" />
      </svg>
      <span className="rc-wordmark-text">reemco<span className="dot">.</span></span>
    </span>
  );
}

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // REEA-279: locale comes from the request itself — rc_locale cookie first,
  // then the coarse Accept-Language hint, then the Arabic-script query text
  // forwarded through the request, then "en". The served HTML carries the
  // right lang/dir and chrome strings on first paint, with no client-side
  // flip and no hydration mismatch.
  const locale = await resolveRequestLocale();
  // REEA-1159: the shopper's explicit theme choice rides the rc_theme cookie
  // and is resolved HERE, on the server, so the first paint already carries
  // data-theme="light|dark" on <html> — no flash of the wrong theme and no
  // inline bootstrap script to nonce under the REEA-1088 CSP path. No cookie
  // means no attribute: the shipped @media (prefers-color-scheme: dark) rules
  // keep following the OS, exactly as before this change.
  const theme = await resolveRequestTheme();
  // REEA-1292 — one baked dateline for the whole document. This is a server
  // component, so the reading is taken once per request and never recomputed
  // on hydration; the label is localized chrome, the digits stay Latin.
  // eslint-disable-next-line react-hooks/purity -- server render clock.
  const datelineTime = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Kuwait",
    hour12: false,
  }).format(new Date());
  const dir = localeDir(locale);
  const t = getStrings(locale);
  // REEA-1321 — the language switch target is built on the SERVER from the
  // address the proxy forwarded, so the served HTML already carries the right
  // `<a href>` with `q`/`market`/`stock`/`page` preserved: the switch works
  // with JS disabled, and no client state is needed for the first paint. The
  // value is normalized into a same-origin path (never a protocol-relative or
  // absolute URL), so the switch cannot become an open redirect.
  let requestPath = "/";
  try {
    requestPath = normalizeRequestPath((await headers()).get("x-request-path"));
  } catch {
    // No request context (unit tests rendering the layout directly): "/".
  }
  const switchHref = localeSwitchHref(locale, requestPath);
  return (
    <html
      lang={locale}
      dir={dir}
      data-theme={theme ?? undefined}
      className={`${plexSans.variable} ${plexArabic.variable} ${plexMono.variable} h-full antialiased`}
    >
      <body className="flex min-h-full flex-col">
        <LocaleProvider locale={locale}>
        {/* REEA-1350 (Mizan §3.15) — "Skip to results" is the first focusable
            element in the DOM, so keyboard and screen-reader shoppers can jump
            the header/nav without tabbing through it. Off-layout until focused. */}
        <a href="#main" className="rc-skip-link">{t.skipToResults}</a>
        {/* REEA-1395 — the app stylesheet is NOT inlined here any more. Each
            route entry module imports `globals.css`, so Next emits one
            render-blocking `<link rel="stylesheet" href="/_next/static/chunks/
            <hash>.css">` in the head: the CSS still arrives before first paint
            (no FOUC) but the ~137 KB body no longer rides every HTML response,
            and a repeat navigation reuses the `immutable` cached asset instead
            of re-downloading it inside the document. Before this, REEA-1290
            read the emitted chunk and copied it into a plain <style> to dodge
            the `inlineCss` triplication; that triplication is gone now that
            the sheet is a link (a link is not a React `precedence` style
            resource), so the document carries no stylesheet body at all.
            REEA-1395 measured this against the REEA-1303 budget. */}
        {/* REEA-1361 — one no-JS rule for the whole document: with scripting
            off the share trigger (which needs JS to open its dialog) is hidden
            and the plain WhatsApp/X anchor list in each ShareMenu's
            <noscript> is shown. Kept here, once, so the page-weight gate does
            not see the same inline sheet repeated per card. */}
        <noscript dangerouslySetInnerHTML={{ __html: "<style>.rc-share-trigger{display:none}</style>" }} />
        {/* REEA-42 interim F2 control for the STATIC-EXPORT host only (Surge):
            Surge cannot emit response headers, so the header CSP from
            src/proxy.ts never runs there. This <meta http-equiv> policy is the
            static-host fallback (React hoists it into <head>).
            REEA-1088: it is now gated on STATIC_EXPORT === "1" — on the live
            server-render hosts (self-hosted box / Vercel) the proxy header
            already ships the strict nonce policy, and a second `'unsafe-inline'`
            script-src meta would only WEAKEN it (a meta policy is enforced
            alongside the header; the intersection is what the browser applies,
            so keeping this one would re-admit every inline script).
            - Browsers ignore CSP-Report-Only in <meta>, so this ships as an
              enforce-mode policy tuned to what the static bundle actually uses
              (inline Next bootstrap scripts => 'unsafe-inline' in script-src;
              no per-request nonces exist on a static host).
            - Keep it compatible with the header policy so a static snapshot
              behaves like the live host for everything else. */}
        {process.env.STATIC_EXPORT === "1" && (
          <meta
            httpEquiv="Content-Security-Policy"
            content="default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'; upgrade-insecure-requests"
          />
        )}
        {/* REEA-1357 (Mizan §3.2, REEA-1287) — the header is ONE fixed-height
            bar: exactly 56px at 375 and 64px at ≥1024, in EN and AR alike
            (mirrored layout only, never a taller AR bar). The bar carries the
            wordmark (22/24px, inline start), the inline nav at ≥1024, the
            centred KUWAIT · KWD · LIVE dateline at ≥1024, and the three 40px
            controls (language / theme / menu). There is NO search field here:
            the hero owns search on the home page and the results shelf owns
            its own form, so the bar cannot grow with a stacked input. All
            menu destinations live in the full-height dialog HeaderMenu opens. */}
        <header className="site-header" role="banner">
          <div className="rc-header-inner">
            {/* REEA-1363 G-22/A-01 — the accessible name must contain the
                visible wordmark ("reemco."), or axe's label-content-name-
                mismatch fires in AR dark. Prefixing the visible text keeps
                the link's home meaning without hiding the brand glyph. */}
            <LocaleLink href="/" className="rc-brand focusable" aria-label={`reemco. ${t.brandHomeAria}`}>
              <Wordmark />
            </LocaleLink>
            <nav className="rc-primary-nav" aria-label={t.primaryNav}>
              <LocaleLink href="/results">{t.navCompare}</LocaleLink>
              <LocaleLink href="/#categories">{t.navCategories}</LocaleLink>
              <LocaleLink href="/about">{t.menuHowCompare}</LocaleLink>
            </nav>
            <span className="rc-dateline" aria-hidden="true">
              KUWAIT · KWD · {t.datelineLive} {datelineTime}
            </span>
            <div className="rc-header-actions">
              <LocaleToggle locale={locale} switchHref={switchHref} />
              <ThemeToggle locale={locale} initialTheme={theme} />
              <HeaderMenu locale={locale} switchHref={switchHref} />
            </div>
          </div>
        </header>
        <main id="main" tabIndex={-1} className="flex-1">{children}</main>
        {/* Direction A footer / trust band: affiliate disclosure EN/AR, method
            link, contact, market/currency line, 44px link targets at 375. */}
        <footer className="rc-footer" role="contentinfo">
          <div
            className="mx-auto w-full"
            style={{ maxWidth: "var(--rc-layout-max-w)", paddingInline: "var(--rc-gutter)" }}
          >
            <div className="rc-colophon-grid">
              <div className="rc-colophon-brand">
                <Wordmark size={24} />
                <p className="rc-disclosure">{t.footerDisclosure}</p>
                <p className="rc-colophon-method">{t.marketLine}</p>
              </div>
              <nav aria-label={t.colophonCompare}>
                <h2>{t.colophonCompare}</h2>
                <LocaleLink href="/results">{t.navCompare}</LocaleLink>
                <LocaleLink href="/results?q=price%20drop">{t.homeAllDrops}</LocaleLink>
                <LocaleLink href="/#categories">{t.navCategories}</LocaleLink>
              </nav>
              <nav aria-label={t.colophonCompany}>
                <h2>{t.colophonCompany}</h2>
                <FooterNav locale={locale} />
              </nav>
              <div>
                <h2>{t.colophonLanguage}</h2>
                <LocaleToggle locale={locale} switchHref={switchHref} />
              </div>
              <nav aria-label={t.colophonCoverage}>
                <h2>{t.colophonCoverage}</h2>
                <LocaleLink href="/about">{t.menuHowCompare}</LocaleLink>
                <LocaleLink href="/contact">{t.footerContact}</LocaleLink>
              </nav>
            </div>
            <p className="rc-footer-legal">
              {t.legalLine} · {t.datelineLive} {datelineTime}
            </p>
          </div>
        </footer>
        </LocaleProvider>
      </body>
    </html>
  );
}
