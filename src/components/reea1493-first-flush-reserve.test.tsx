// @vitest-environment jsdom
/**
 * REEA-1493 — the AR 1280 laptop residual CLS (0.23–0.27 intermittent) on the
 * served `f1c0783` stamp: the streamed first-flush ghost reserved 192px while
 * the settled rank-1 card was 615–775px, the above-shelf ghosts over-reserved
 * (meta 24px vs the settled 16px, coverage 7lh of the AR 21px stamp override
 * vs the settled 12px/18px line), and the category zero-hero honesty line had
 * a null fallback. Each late segment then moved the already-painted shelf.
 *
 * These pins hold the four reserves that make the swap height-neutral:
 *  1. the first-flush slot reserves the settled card geometry;
 *  2. the meta ghost's count line rides the settled `.rc-results-meta` class;
 *  3. the coverage ghost carries the settled line's `rc-coverage-top` grammar
 *     and the CSS tier is the settled wrapping on both sides;
 *  4. a category word reserves the zero-hero line's slot (deterministic from
 *     the query via `categoryIntent`, the same table the classifier reads).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/results",
  useRouter: () => ({ refresh: () => {}, replace: () => {} }),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import ResultsClient from "@/components/ResultsClient";

const PENDING: Promise<never> = new Promise(() => {});

describe("REEA-1493 — first-flush reserves on the streamed results shell", () => {
  it("reserves the settled rank-1 card slot under the collecting rows", () => {
    const html = renderToStaticMarkup(
      <ResultsClient query="laptop" page={1} country={null} stages={[PENDING]} laneTotal={20} locale="ar" />,
    );
    // The card slot: the settled card geometry, not the bare 192px row stack.
    expect(html).toContain('class="rc-first-flush-slot"');
    expect(html).toContain('data-first-flush-slot="true"');
    expect(html).toContain('class="rc-state-rows"');
  });

  it("makes the meta ghost carry the settled count line's own class", () => {
    const html = renderToStaticMarkup(
      <ResultsClient query="laptop" page={1} country={null} stages={[PENDING]} laneTotal={20} locale="ar" />,
    );
    expect(html).toContain('class="rc-results-meta"');
    expect(html).toContain('data-meta-ghost="true"');
  });

  it("no longer reserves a coverage-line box (the coverage sentence is gone)", () => {
    const html = renderToStaticMarkup(
      <ResultsClient query="laptop" page={1} country={null} stages={[PENDING]} laneTotal={20} locale="ar" />,
    );
    // REEA-1773 — the coverage sentence was removed, so a hidden coverage
    // ghost would reserve space that the settled page never fills.
    expect(html).not.toContain("data-coverage-ghost");
    expect(html).toContain('data-meta-ghost="true"');
  });

  it("reserves the zero-hero honesty slot for a category word", () => {
    const html = renderToStaticMarkup(
      <ResultsClient query="laptop" page={1} country={null} stages={[PENDING]} laneTotal={20} locale="ar" />,
    );
    // AC-10: a category word always states the similar-items line, so its
    // slot is deterministic from the query alone.
    expect(html).toContain('data-zero-hero-reserve="true"');
  });

  it("does not reserve the zero-hero slot for an exact-model query", () => {
    const html = renderToStaticMarkup(
      <ResultsClient query="iPhone 17 Pro" page={1} country={null} stages={[PENDING]} laneTotal={20} locale="en" />,
    );
    expect(html).not.toContain('data-zero-hero-reserve="true"');
  });
});

describe("REEA-1493 — CSS reserves", () => {
  const raw = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
  const css = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, "");

  it("reserves the settled card geometry in the first-flush slot", () => {
    expect(css).toContain("--rc-first-card-reserve:640px");
    expect(css).toContain(".rc-first-flush-slot{min-height:var(--rc-first-card-reserve);}");
    expect(css).toContain(".rc-first-flush-slot{min-height:560px;}");
  });

  it("sizes the coverage box as the settled wrapping on both sides", () => {
    expect(css).toContain(".meta-stamp.coverage-line{min-height:6lh!important;}");
    expect(css).toContain("html[lang=\"ar\"].meta-stamp.coverage-line{min-height:10lh!important;}");
    // the old ghost-only hook must not come back
    expect(css).not.toContain('[data-coverage-ghost="true"]{min-height');
  });

  it("reserves the zero-hero line's settled height", () => {
    expect(css).toContain(".zero-hero-reserve{min-height:2lh;}");
    expect(css).toContain(".zero-hero-reserve{min-height:4lh;}");
  });
});
