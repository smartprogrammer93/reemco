import LocaleLink from "@/components/LocaleLink";
import LocaleToggle from "@/components/LocaleToggle";
import ThemeToggle from "@/components/ThemeToggle";
import BrandLockup from "@/components/chrome/BrandLockup";
import InstallApp from "@/components/chrome/InstallApp";
import { shopperCopy } from "@/lib/shopper-copy";
import { type Locale } from "@/lib/i18n";
import { COMPARE_ENABLED } from "@/lib/features";
import type { Theme } from "@/lib/theme";
import { getStrings } from "@/lib/i18n";

/**
 * Brand and chrome v2 — the site footer.
 *
 * A light brand-tinted band on the same 1200px grid as the header, four
 * groups (Brand, Shop, Company, Help), proportional type and no monospace,
 * letter-spacing or caps anywhere. The legal line is a fixed string — the year
 * and the currency are literals, never a render-time clock read. On mobile the
 * links sit in two columns so the footer is compact instead of one link per
 * line.
 *
 * Language and theme are real settings here: the theme control is a
 * `<button aria-pressed>` that writes the theme cookie.
 */
export default function SiteFooter({
  locale,
  theme,
  switchHref,
}: {
  locale: Locale;
  theme: Theme | null;
  switchHref: string;
}) {
  const t = getStrings(locale);
  const shop = shopperCopy(locale);
  const links = [
    { heading: t.colophonShop, items: [
      { href: "/#departments", label: t.navCategories },
      { href: "/price-drops", label: t.footerPriceDrops },
      { href: "/wishlist", label: shop.navWishlist },
      ...(COMPARE_ENABLED ? [{ href: "/compare", label: shop.navCompare }] : []),
    ] },
    { heading: t.colophonCompany, items: [
      { href: "/about", label: t.footerAbout },
      { href: "/about", label: t.menuHowCompare },
    ] },
    { heading: t.colophonHelp, items: [
      { href: "/contact", label: t.footerContact },
      { href: "/privacy", label: t.footerPrivacy },
    ] },
  ];

  return (
    <footer className="sc-footer" role="contentinfo">
      <div className="sc-footer-inner">
        <div className="sc-footer-grid">
          <div className="sc-footer-brand">
            <BrandLockup locale={locale} size="footer" wordmark={t.wordmark} aria={t.brandHomeAria} />
            <p className="sc-footer-tagline">{t.footerTagline}</p>
            <div className="sc-footer-settings">
              <LocaleToggle locale={locale} switchHref={switchHref} variant="text" className="sc-footer-lang" />
              <ThemeToggle locale={locale} initialTheme={theme} variant="footer" />
              <InstallApp locale={locale} />
            </div>
          </div>
          <div className="sc-footer-links">
            {links.map((group) => (
              <div key={group.heading}>
                <h2>{group.heading}</h2>
                <ul>
                  {group.items.map((item) => (
                    <li key={`${item.href}-${item.label}`}>
                      <LocaleLink href={item.href}>{item.label}</LocaleLink>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
        <p className="sc-footer-legal">{t.footerLegal}</p>
      </div>
    </footer>
  );
}
