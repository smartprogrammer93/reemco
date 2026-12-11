"use client";

import LocaleLink, { useDocumentLocale } from "@/components/LocaleLink";
import { usePathname } from "next/navigation";
import { type Locale } from "@/lib/i18n";
import { localeHref } from "@/lib/locale-url";
import { useStrings } from "@/components/StringsProvider";

/* REEA-181: each footer label now lands on its own route (previously all
 * three pointed at "/"), and the anchor matching the current route carries
 * aria-current="page". Markup and styles are identical to the old inline
 * nav — only hrefs and aria-current change. Same usePathname pattern as
 * HeaderSearch; server-rendered on first paint, no loading flash.
 * REEA-279: the three labels + the nav aria-label ride the static EN/AR
 * table (footerAbout/footerPrivacy/footerContact/footerNav).
 * REEA-1321: the href is locale-scoped, so aria-current must compare the
 * pathname against the LOCALIZED href (`/ar/about` on an Arabic page). */
const LINKS = [
  { href: "/about", key: "footerAbout" },
  { href: "/privacy", key: "footerPrivacy" },
  { href: "/contact", key: "footerContact" },
] as const;

export default function FooterNav({ locale }: { locale?: Locale }) {
  const documentLocale = useDocumentLocale();
  const t = useStrings();
  const pathname = usePathname();
  const active = locale ?? documentLocale;
  return (
    <nav className="rc-footer-links" aria-label={t.footerNav}>
      {LINKS.map(({ href, key }) => (
        <LocaleLink
          key={href}
          href={href}
          aria-current={pathname === localeHref(active, href) ? "page" : undefined}
          className="hover:underline"
        >
          {t[key]}
        </LocaleLink>
      ))}
    </nav>
  );
}
