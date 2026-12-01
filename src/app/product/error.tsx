"use client";

import ProductResultCard from "@/components/ProductResultCard";
// REEA-1395 — the boundary replaces the page on an error, so it names the
// external app sheet itself.
import "../globals.css";

export default function ProductError({ reset }: { error: Error; reset: () => void }) {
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
          Something went wrong
        </h2>
        <p className="mt-1" style={{ font: "var(--rc-text-body)", color: "var(--rc-body-text)" }}>
          We couldn&apos;t load this product. Please try again.
        </p>
        <button type="button" onClick={reset} className="btn-primary focusable mt-4 h-10 px-4">
          Retry
        </button>
      </div>
    </div>
  );
}
