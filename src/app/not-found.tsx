// REEA-1395 — the root layout now imports globals.css directly, so the sheet
// is a build-emitted, content-hashed static asset referenced by one <link>.
// This import is kept (deduped by the bundler) so the 404 route's graph also
// names the sheet explicitly; the layout link is what every document carries.
import "./globals.css";
import LocaleLink from "@/components/LocaleLink";
import { getStrings, type Locale } from "@/lib/i18n";
import { EXAMPLE_QUERIES } from "@/lib/example-queries";
import { resolveRequestLocale } from "@/lib/i18n-server";

/* Theme v1 §3.5: not-found gets the same care as the happy path. REEA-1818 —
   the example pills follow the page language, like the home hero. */

export default async function NotFound() {
  const locale = await resolveRequestLocale();
  const t = getStrings(locale);
  return (
    <div className="text-center" style={{ padding: "var(--rc-space-12) 0" }}>
      <h1 style={{ font: "var(--rc-text-display)", color: "var(--rc-ink)" }}>
        {t.notFoundTitle}
      </h1>
      <p className="mt-2" style={{ font: "var(--rc-text-body)", color: "var(--rc-body-text)" }}>
        {t.notFoundBody}
      </p>
      <div className="flex flex-wrap justify-center gap-4" style={{ marginTop: "var(--rc-space-4)" }}>
        {(EXAMPLE_QUERIES[locale as Locale] ?? EXAMPLE_QUERIES.en).map((q) => (
          <LocaleLink
            key={q}
            href={`/results?q=${encodeURIComponent(q)}`}
            className="hover:underline"
            style={{ font: "var(--rc-text-small)", color: "var(--rc-primary)" }}
          >
            {q}
          </LocaleLink>
        ))}
      </div>
    </div>
  );
}
