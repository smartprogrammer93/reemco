import StaticPage, { StaticSection } from "@/components/StaticPage";
import { getStrings } from "@/lib/i18n";
import { resolveRequestLocale } from "@/lib/i18n-server";
import { siteOrigin } from "@/lib/site-origin";
import { localeAlternates } from "@/lib/locale-url";
import type { Metadata } from "next";
import "../surfaces.css";
// REEA-1395 — external app sheet, imported after surfaces.css for cascade order.
import "../globals.css";

/* REEA-181 — plain-language privacy summary; copy is final per the accepted
   design spec. */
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
    path: "/privacy",
  });
  return {
    title: "Privacy – Reemco",
    description: "What Reemco records, and why — in plain language.",
    alternates: { canonical: alternates.canonical, languages: alternates.languages },
  };
}

export default async function PrivacyPage() {
  const locale = await resolveRequestLocale();
  const t = getStrings(locale);
  return (
    <StaticPage title={t.privacyTitle}>
      <p style={{ font: "var(--rc-text-body)", color: "var(--rc-body-text)" }}>
        {t.privacyLead}
      </p>
      <StaticSection label={t.privacyRecordLabel}>
        {t.privacyRecordBody}
      </StaticSection>
      <StaticSection label={t.privacyWhyLabel}>
        {t.privacyWhyBody}
      </StaticSection>
      <StaticSection label={t.privacyLeaveLabel}>
        {t.privacyLeaveBody}
      </StaticSection>
    </StaticPage>
  );
}
