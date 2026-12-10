import StaticPage, { StaticSection } from "@/components/StaticPage";
import { catalogDb } from "@/lib/catalog/db";
import { readServingStores } from "@/lib/catalog/stores-read";
import { getStrings } from "@/lib/i18n";
import { resolveRequestLocale } from "@/lib/i18n-server";
import { siteOrigin } from "@/lib/site-origin";
import { localeAlternates } from "@/lib/locale-url";
import type { Metadata } from "next";
import "../surfaces.css";
// REEA-1395 — external app sheet, imported after surfaces.css for cascade order.
import "../globals.css";

/* REEA-181 — copy blocks are final per the accepted design spec; keep each
   page ≈ one screen at 375px. */
/**
 * REEA-1321 — the trust pages are indexable too, so they carry a
 * self-referencing canonical per locale and the reciprocal en/ar/x-default
 * alternates instead of the bare static `metadata` object (which could not
 * name a locale URL). The copy is unchanged.
 */
export async function generateMetadata(): Promise<Metadata> {
  const locale = await resolveRequestLocale();
  const alternates = localeAlternates({
    locale,
    origin: siteOrigin(),
    path: "/about",
  });
  return {
    title: "About – Reemco",
    description: "What Reemco compares, which Kuwait stores it covers, and how fresh its prices are.",
    alternates: { canonical: alternates.canonical, languages: alternates.languages },
  };
}

export default async function AboutPage() {
  const locale = await resolveRequestLocale();
  const t = getStrings(locale);
  // "How we compare" is the catalog's true roster: a store appears only while
  // it holds a fresh, in-stock Kuwait offer. No hard-coded adapter list.
  let whoBody = t.aboutWhoEmpty;
  try {
    const serving = await readServingStores(catalogDb(), new Date());
    if (serving.names.length > 0) whoBody = `${serving.names.join(" · ")}.`;
  } catch {
    whoBody = t.aboutWhoEmpty;
  }
  return (
    <StaticPage title={t.aboutTitle}>
      <StaticSection label={t.aboutWhatLabel}>
        {t.aboutWhatBody}
      </StaticSection>
      <StaticSection label={t.aboutWhoLabel}>
        {whoBody}
      </StaticSection>
      <StaticSection label={t.aboutFreshLabel}>
        {t.aboutFreshBody}
      </StaticSection>
    </StaticPage>
  );
}
