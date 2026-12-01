// @vitest-environment jsdom
/**
 * REEA-1516 AC-1 — the page-level collection age on `/c/<slug>`.
 *
 * The EN category page must carry the same honest age grammar the results
 * page uses (`collected live 20s ago`), above the first card, and a shelf older
 * than 60 s must never read "just now". The AR twin carries the same line in
 * Arabic (`جُمعت مباشرة قبل 20 ثانية`). A missing/rejected stamp renders no
 * claim rather than fabricating one.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import CategoryAgeLine from "@/components/CategoryAgeLine";
import type { CategoryStage } from "@/lib/category-shelf";

afterEach(cleanup);

const NOW = Date.parse("2026-11-28T12:00:00Z");

function stage(collectedAtEpochMs: number | undefined): CategoryStage {
  return {
    cards: [],
    notes: [],
    collectedAt: collectedAtEpochMs ? new Date(collectedAtEpochMs).toISOString() : undefined,
    collectedAtEpochMs,
    settled: true,
    partial: false,
    answeredTerms: 1,
    totalTerms: 1,
  };
}

async function renderAge(
  stages: Promise<CategoryStage>[],
  locale: "en" | "ar" = "en",
  renderStartMs: number = NOW,
) {
  const el = await CategoryAgeLine({ stages, locale, renderStartMs });
  const { container } = render(<>{el}</>);
  return container;
}

describe("REEA-1516 AC-1 — the category page-level age line", () => {
  it("renders the numeric EN age for a warm shelf (20 s old)", async () => {
    const container = await renderAge([Promise.resolve(stage(NOW - 20_000))]);
    expect(container.textContent).toBe("collected live 20s ago");
    expect(container.querySelector("[data-category-age-secs]")?.getAttribute("data-category-age-secs")).toBe("20");
  });

  it("never renders 'just now' on a shelf older than 60 s", async () => {
    const container = await renderAge([Promise.resolve(stage(NOW - 75_000))]);
    expect(container.textContent).toBe("collected live 1m ago");
    expect(container.textContent).not.toContain("just now");
  });

  it("keeps 'just now' for a collection inside the render clock", async () => {
    // The live fan-out stamps offers AFTER renderStartMs; the age floors at 0.
    const container = await renderAge([Promise.resolve(stage(NOW + 400))]);
    expect(container.textContent).toBe("collected live just now");
  });

  it("renders the Arabic twin with the correct counted-noun phrase", async () => {
    const container = await renderAge([Promise.resolve(stage(NOW - 20_000))], "ar");
    expect(container.textContent).toBe("جُمعت مباشرة قبل 20 ثانية");
  });

  it("renders the Arabic just-now bucket for a fresh shelf", async () => {
    const container = await renderAge([Promise.resolve(stage(NOW))], "ar");
    expect(container.textContent).toBe("جُمعت مباشرة الآن");
  });

  it("renders no age claim when the final flush carries no stamp", async () => {
    const container = await renderAge([Promise.resolve(stage(undefined))]);
    expect(container.textContent).toBe("");
  });

  it("renders no age claim when the final flush rejects", async () => {
    const container = await renderAge([Promise.reject(new Error("boom"))]);
    expect(container.textContent).toBe("");
  });
});
