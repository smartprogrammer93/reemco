"use client";

/**
 * REEA-1689 — the explicit PARTIAL stamp a degraded serve paints above the
 * last-good shelf.
 *
 * The problem it answers: during a collection window the shopper used to get a
 * bare "temporarily unavailable" page with the query dropped and no shelf.
 * When a stored shelf exists, the page now paints it, and this stamp makes the
 * staleness honest: it names the shelf's own collection time, its age at serve
 * time, the lanes that did not answer, and gives one "Check again" control
 * that re-runs the SAME query (the URL, and therefore `q`, is preserved). It
 * never claims a fresh collection.
 *
 * The stamp reads the serve's own snapshot promise, so it appears exactly when
 * that snapshot is the last-good shelf (`lastGoodShelf`), and renders nothing
 * on a normal live serve.
 */
import { use } from "react";
import { useRouter } from "next/navigation";
import { collectedAgeLabel, fill, getStrings, type Locale } from "@/lib/i18n";
import { markLiveRefresh, withRefreshBypass } from "@/lib/query-cache";
import type { LiveSearchResult } from "@/lib/collect/coverage";
import { kuwaitClock } from "@/components/CollectionStrip";

function namesText(locale: Locale, names: readonly string[]): string {
  const shown = names.slice(0, 3);
  const rest = names.length - shown.length;
  const separator = locale === "ar" ? "، " : ", ";
  const tail = rest > 0 ? (locale === "ar" ? ` و${rest} أخرى` : ` and ${rest} more`) : "";
  return `${shown.join(separator)}${tail}`;
}

export default function PartialShelfStamp({
  stage,
  locale,
}: {
  stage: Promise<LiveSearchResult>;
  locale: Locale;
}) {
  const snap = use(stage);
  const router = useRouter();
  const shelf = snap.lastGoodShelf;
  if (!shelf) return null;
  const t = getStrings(locale);
  const time = kuwaitClock(shelf.at) ?? "—";
  const age = collectedAgeLabel(locale, Math.round(shelf.ageMs / 1000));
  // REEA-291 AC4 / REEA-439 — the ONE live re-fetch path: stamp the one-shot
  // refresh cookie and ride a unique `_r=` URL so the bounded edge window
  // cannot answer the retry from the same degraded entry. The query stays in
  // the address, so "Check again" re-runs exactly what the shopper searched.
  const onCheckAgain = () => {
    markLiveRefresh();
    if (typeof window !== "undefined") {
      router.replace(withRefreshBypass(window.location.href, Date.now()));
      return;
    }
    router.refresh();
  };
  return (
    <div
      className="result-card rc-partial-shelf"
      role="status"
      data-partial-shelf="true"
      data-partial-shelf-at={shelf.at}
      data-partial-shelf-age-s={Math.round(shelf.ageMs / 1000)}
      data-partial-shelf-missing={shelf.missingLanes.join("|")}
      data-partial-shelf-reason={shelf.reason}
      style={{
        borderLeft: "3px solid var(--rc-warn)",
        background: "var(--rc-warn-bg)",
        marginBottom: "var(--rc-space-3, 0.75rem)",
        padding: "0.75rem 1rem",
      }}
    >
      <p className="meta-stamp" style={{ color: "var(--rc-ink)", fontWeight: 700 }}>
        {t.partialShelfTitle}
      </p>
      <p style={{ font: "var(--rc-text-body)", color: "var(--rc-body-text)" }}>
        {fill(t.partialShelfBody, { time, age })}
      </p>
      {shelf.missingLanes.length > 0 ? (
        <p style={{ font: "var(--rc-text-body)", color: "var(--rc-muted)" }}>
          {fill(t.partialShelfMissing, { names: namesText(locale, shelf.missingLanes) })}
        </p>
      ) : null}
      <button
        type="button"
        onClick={onCheckAgain}
        className="btn-primary focusable mt-2 min-h-11 px-4"
      >
        {t.partialShelfCheckAgain}
      </button>
    </div>
  );
}
