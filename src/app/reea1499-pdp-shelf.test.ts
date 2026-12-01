/**
 * REEA-1499 — the PDP serves its labelled crawl shelf instead of starting a
 * per-product fan-out when every painted row is inside the shelf TTL.
 *
 * This is the acceptance-2 pin for the sitemap's dominant indexable surface:
 * a second crawler fetch of a /product/* URL inside the TTL must not trigger a
 * new adapter fan-out, and the served page must keep the honest collection
 * stamp (the "checked Xm ago" label derives from it).
 *
 * Exercises the real page module (server component called directly) so the
 * wiring in lib/pdp-page-data.ts is what is measured, not the helper alone.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CollectJob } from "@/lib/collect/types";
import type { NormalizedProduct } from "@/types/product";
import ProductHero from "@/components/ProductHero";
import { CRAWL_SHELF_TTL_MS } from "@/lib/crawl-shelf";

const mocks = vi.hoisted(() => ({
  startStaged: vi.fn(),
  resolveIdentity: vi.fn(),
  afterTasks: [] as Array<() => unknown>,
}));

// Keep the REAL shelfProductCollection: the page must use it before deciding
// whether to start the live re-check.
vi.mock("@/lib/collect/runner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/collect/runner")>();
  return { ...actual, startProductCollectionStaged: mocks.startStaged };
});

vi.mock("@/lib/product-identity", () => ({
  resolveProductIdentity: mocks.resolveIdentity,
}));

vi.mock("next/server", () => ({
  after: (task: () => unknown) => {
    mocks.afterTasks.push(task);
  },
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => ({ get: () => null }),
}));

import ProductPage from "./product/[productId]/page";

const observedAt = new Date(Date.now() - 30_000).toISOString();

function shelfProduct(): NormalizedProduct {
  return {
    productId: "reea1499-shelf",
    title: "Crawl Shelf Probe",
    brand: "Test",
    offers: [
      {
        merchant: "Xcite",
        price: 499,
        currency: "KWD",
        url: "https://xcite.com/p/1",
        inStock: true,
        collectedAt: observedAt,
        collectedAtEpochMs: Date.parse(observedAt),
      },
    ],
    coupons: [],
    variations: [],
    alternatives: [],
  };
}

type HeroElement = {
  props: {
    product: NormalizedProduct;
    firstStage?: Promise<CollectJob | null>;
  };
};

function findHero(node: unknown): HeroElement | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findHero(child);
      if (found) return found;
    }
    return null;
  }
  const el = node as { type?: unknown; props?: { children?: unknown } };
  if (el.type === ProductHero) return el as unknown as HeroElement;
  return el.props ? findHero(el.props.children) : null;
}

function renderPage() {
  return ProductPage({
    params: Promise.resolve({ productId: "reea1499-shelf" }),
    searchParams: Promise.resolve({}),
  } as unknown as Parameters<typeof ProductPage>[0]);
}

beforeEach(() => {
  mocks.afterTasks.length = 0;
  mocks.startStaged.mockReset();
  mocks.resolveIdentity.mockReset();
  mocks.resolveIdentity.mockResolvedValue(shelfProduct());
  delete process.env.STATIC_EXPORT;
});

describe("REEA-1499 PDP crawl shelf", () => {
  it("serves a fresh stamped shelf without starting a per-product fan-out", async () => {
    const el = await renderPage();

    // Acceptance 2: no adapter fan-out for a warm crawler hit.
    expect(mocks.startStaged).not.toHaveBeenCalled();

    // The shelf still hands the panel a terminal firstStage, so the offer
    // table and the JSON-LD describe the same live-collected rows.
    const hero = findHero(el);
    expect(hero).not.toBeNull();
    const firstStage = hero?.props.firstStage;
    expect(firstStage).toBeInstanceOf(Promise);
    await expect(firstStage).resolves.toMatchObject({
      status: "complete",
      offers: [{ merchant: "Xcite", collectedAt: observedAt }],
    });

    // The honest label source survives: the painted row keeps its stamp.
    expect(hero?.props.product.offers[0].collectedAt).toBe(observedAt);

    // The after() tail still exists and resolves immediately (no run to hold).
    expect(mocks.afterTasks).toHaveLength(1);
    await expect(
      (mocks.afterTasks[0] as () => Promise<unknown>).call(null),
    ).resolves.toMatchObject({ status: "complete" });
  });

  it("falls back to the live re-check once the shelf is older than the TTL", async () => {
    const aged = new Date(Date.now() - CRAWL_SHELF_TTL_MS - 1_000).toISOString();
    mocks.resolveIdentity.mockResolvedValue({
      ...shelfProduct(),
      offers: [
        {
          ...shelfProduct().offers[0],
          collectedAt: aged,
          collectedAtEpochMs: Date.parse(aged),
        },
      ],
    });
    mocks.startStaged.mockResolvedValue({
      jobId: "job-live",
      firstStage: Promise.resolve({
        jobId: "job-live",
        productId: "reea1499-shelf",
        status: "complete",
        mode: "live",
        startedAt: aged,
        subtasks: [],
        offers: [],
      } satisfies CollectJob),
      finalStage: Promise.resolve({
        jobId: "job-live",
        productId: "reea1499-shelf",
        status: "complete",
        mode: "live",
        startedAt: aged,
        subtasks: [],
        offers: [],
      } satisfies CollectJob),
    });

    await renderPage();

    // The shelf aged out, so the live re-check must run (refresh on the next
    // request, exactly as the ticket requires).
    expect(mocks.startStaged).toHaveBeenCalledTimes(1);
  });
});
