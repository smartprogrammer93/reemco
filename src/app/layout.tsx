import type { Metadata, Viewport } from "next";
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
import { LocaleProvider } from "@/components/LocaleLink";
import { StringsProvider } from "@/components/StringsProvider";
import { pickClientStrings } from "@/lib/i18n-client";
import SiteHeader from "@/components/chrome/SiteHeader";
import SiteFooter from "@/components/chrome/SiteFooter";
import MobileTabBar from "@/components/chrome/MobileTabBar";
import ServiceWorkerRegister from "@/components/chrome/ServiceWorkerRegister";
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
  // 500 is merged into 600: the design uses 400/600/700 on shopper surfaces,
  // and every declared weight is a face the browser can fetch. 500 would map
  // to 400 when absent, so the utility classes are unchanged.
  weight: ["400", "600", "700"],
  display: "swap",
  // REEA-1860 — no font <link rel=preload>. Eight woff2 files (~209 KB) were
  // fetched in the first burst alongside the render-blocking sheet and the
  // route chunks, starving the paint on a 1.6 Mbps link. With swap + the
  // size-adjusted fallback next/font emits, the browser now fetches only the
  // faces the rendered text actually uses, after first paint.
  preload: false,
});

/* REEA-1893 item 7 — the Arabic webfont must never re-wrap the page after
 * first paint. With `swap` the fallback laid out the page and the real face
 * then changed every line's width (CLS 0.09-0.11 on /ar home, measured on
 * production 2026-12-10). `optional` gives the face a short block window and
 * no swap period: a first visit paints the size-adjusted fallback and a cached
 * visit paints the real face from the start, so the layout never jumps. The
 * face is not preloaded: the EN pages share this layout and should not pay for
 * it (REEA-1860). */
const plexArabic = IBM_Plex_Sans_Arabic({
  variable: "--font-plex-arabic",
  subsets: ["arabic"],
  weight: ["400", "600", "700"],
  display: "optional",
  preload: false,
});

const plexMono = IBM_Plex_Mono({
  variable: "--font-plex-mono",
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  display: "swap",
  preload: false,
});

/**
 * The chrome in this layout (SiteHeader/LocaleToggle) follows the live address
 * with usePathname/useSearchParams (REEA-1847). A statically prerendered page
 * cannot render a component that reads useSearchParams without a Suspense
 * boundary, so the shell pages (/about, /privacy, /contact, /404) render per
 * request. They are cheap, and the header/footer stay in the served HTML.
 */
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Reemco Price Compare",
  description: "Prices, coupons and stock, compared honestly across retailers.",
  other: { referrer: "strict-origin-when-cross-origin" },
};

/**
 * The installable app runs standalone, so the page must be allowed to extend
 * under the home indicator and the notch for `env(safe-area-inset-*)` to
 * report a real inset. The phone chrome pads itself with those insets.
 */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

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
  // means no attribute: the shipped dark rules keep following the OS.
  const theme = await resolveRequestTheme();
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
          <StringsProvider strings={pickClientStrings(t)}>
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
            of re-downloading it inside the document. */}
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
        {/* Brand and chrome v2 (docs/design/chrome.md): one 72px header row on
            the content grid, the search field on every page except Home, the
            text language switch, no desktop hamburger and no freshness strip.
            The Home and Results screens keep their own bodies; this ticket
            replaces only the shared layout under them. */}
        <SiteHeader
          locale={locale}
          theme={theme}
          switchHref={switchHref}
          requestPath={requestPath}
        />
        <main id="main" tabIndex={-1} className="flex-1">{children}</main>
        {/* Phone shopping-app navigation (plan D3.3): a fixed bottom tab bar,
            hidden at >= 768 px. It sits after the content in the DOM, so a
            keyboard user reaches it after the page body. */}
        <MobileTabBar locale={locale} />
        {/* Chrome v2 footer: light brand-tinted band, four real groups, the
            language and theme settings, one proportional legal line. */}
        <SiteFooter locale={locale} theme={theme} switchHref={switchHref} />
        {/* Plan §5.4 — installable PWA. Registration runs after load, in
            production only, so it never competes with the first paint. */}
        <ServiceWorkerRegister />
          </StringsProvider>
        </LocaleProvider>
      </body>
    </html>
  );
}
