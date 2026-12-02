/**
 * REEA-1322 AC5 — a shared PDP whose live collection fails entirely must not
 * present the inherited `o=`/click seed as the final answer.
 *
 * The seed rows are real live-collected data, but they are not this visit's
 * answer. When the page's own run fails with no live row, the hero keeps the
 * figure visible AND labels it degraded with a retry, so a shopper (or QA) can
 * never read the seed as this visit's confirmed price.
 */
// @vitest-environment jsdom
import { Suspense, act } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProductHero from "@/components/ProductHero";
import { resetSessionCacheForTests } from "@/lib/collect/useCollection";
import type { CollectJob, LiveOffer } from "@/lib/collect/types";
import type { NormalizedProduct } from "@/types/product";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

beforeEach(() => resetSessionCacheForTests());
afterEach(() => {
  cleanup();
  resetSessionCacheForTests();
});

const PRODUCT_ID = "apple-iphone17-pro-256gb";
const STAMP = new Date(Date.now() - 42_000).toISOString();

function offer(merchant: string, price: number, url: string): LiveOffer {
  return {
    merchant,
    domain: `${merchant.toLowerCase()}.com.kw`,
    price,
    currency: "KWD",
    url,
    inStock: true,
    collectedAt: STAMP,
    collectedAtEpochMs: Date.parse(STAMP),
    method: "cache",
  };
}

/** The clicked card's rows: the only offer set this render has. */
const seeded: LiveOffer[] = [
  offer("Wibi", 314.9, "https://wibi.com.kw/apple-iphone-17-pro-256gb"),
  offer("Eureka", 331.9, "https://www.eureka.com.kw/details/275096"),
];

function product(): NormalizedProduct {
  return {
    productId: PRODUCT_ID,
    title: "Apple iPhone 17 Pro 256Gb Silver",
    brand: "Apple",
    offers: seeded as unknown as NormalizedProduct["offers"],
    coupons: [],
    variations: [],
    alternatives: [],
  };
}

function failedJob(): CollectJob {
  return {
    jobId: "job-reea1322-failed",
    productId: PRODUCT_ID,
    status: "failed",
    mode: "live",
    startedAt: STAMP,
    finishedAt: STAMP,
    subtasks: [
      { retailer: "Wibi", domain: "wibi.com.kw", status: "failed", offersFound: 0 },
      { retailer: "Eureka", domain: "eureka.com.kw", status: "timeout", offersFound: 0 },
    ],
    offers: [],
  };
}

async function renderHero(): Promise<HTMLElement> {
  let container!: HTMLElement;
  await act(async () => {
    const result = render(
      <Suspense fallback={null}>
        <ProductHero product={product()} locale="en" firstStage={Promise.resolve(failedJob())} />
      </Suspense>,
    );
    container = result.container;
  });
  return container;
}

describe("REEA-1322 AC5 — a failed collection degrades the seed, never silences it", () => {
  it("labels the inherited figure as degraded and offers a retry", async () => {
    const container = await renderHero();
    // The figure stays visible (the seed is real live-collected data)…
    expect(container.querySelector(".rc-product-price")?.textContent).toContain("314.90");
    // …but it is explicitly degraded, with the retry beside it.
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Retailers didn’t answer this time");
    expect(
      Array.from(container.querySelectorAll("button")).some((b) =>
        (b.textContent ?? "").includes("Try again"),
      ),
    ).toBe(true);
    // The in-run provisional label is not the degraded claim.
    expect(container.querySelector(".rc-provisional")?.textContent).toContain(
      "Retailers didn’t answer this time",
    );
  });
});
