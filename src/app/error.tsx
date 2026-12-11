"use client";

// REEA-1395 — the boundary replaces the page on an error, so it names the
// external app sheet itself; otherwise the error state would paint unstyled.
import "./globals.css";
import { useStrings } from "@/components/StringsProvider";

/* Brief v4 error state: inline card (no overlay), plain human message.
 *
 * Retry reloads the document instead of calling reset(). reset() re-renders
 * from the same payload, so it cannot repair a page whose RSC payload was cut
 * off (a worker or proxy ended the stream early: React error #412,
 * "Connection closed"). A document reload fetches the page again at the same
 * URL, so the query survives exactly. */
export default function GlobalRouteError({ reset }: { error: Error; reset: () => void }) {
  // REEA-1321 — the boundary renders inside the root layout, so it reads the
  // document locale the server resolved (an /ar error state must not flip to
  // EN chrome because the cookie says en).
  const t = useStrings();
  // `reset` stays in the prop contract because React passes it; only a full
  // reload can replace a truncated payload.
  void reset;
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
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="btn-primary focusable mt-4 min-h-11 px-4"
        >
          {t.retry}
        </button>
      </div>
    </div>
  );
}
