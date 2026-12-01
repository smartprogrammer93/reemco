"use client";

import { getStrings } from "@/lib/i18n";
import { useDocumentLocale } from "@/components/LocaleLink";
// REEA-1395 — the boundary replaces the page on an error, so it names the
// external app sheet itself; otherwise the error state would paint unstyled.
import "./globals.css";

/* Brief v4 error state: inline card (no overlay), plain human message; Retry
 * re-runs with the same URL, so the query survives exactly. */
export default function GlobalRouteError({ reset }: { error: Error; reset: () => void }) {
  // REEA-1321 — the boundary renders inside the root layout, so it reads the
  // document locale the server resolved (an /ar error state must not flip to
  // EN chrome because the cookie says en).
  const t = getStrings(useDocumentLocale());
  return (
    <div
      className="mx-auto w-full px-6 py-6"
      style={{ maxWidth: "var(--rc-layout-max-w)" }}
    >
      <div
        className="result-card"
        role="alert"
        style={{ borderLeft: "3px solid var(--rc-error)", background: "var(--rc-error-bg)" }}
      >
        <h2 style={{ font: "var(--rc-text-title)", color: "var(--rc-ink)" }}>
          {t.errorTitle}
        </h2>
        <p className="mt-1" style={{ font: "var(--rc-text-body)", color: "var(--rc-body-text)" }}>
          {t.errorBody}
        </p>
        <button type="button" onClick={reset} className="btn-primary focusable mt-4 min-h-11 px-4">
          {t.retry}
        </button>
      </div>
    </div>
  );
}
