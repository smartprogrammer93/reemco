// @vitest-environment jsdom
/**
 * REEA-1917 item 2 — the phone swipe row peeks, and the placeholder
 * illustration never shows through a transparent product photo.
 */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SwipeRow, SwipeRowItem } from "@/components/ds/SwipeRow";
import { ProductCard } from "@/components/ds/ProductCard";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => cleanup());

describe("phone swipe row", () => {
  it("bleeds to the screen edge with a partial next card", () => {
    const { container } = render(
      <SwipeRow label="Deals">
        <SwipeRowItem>
          <span>one</span>
        </SwipeRowItem>
        <SwipeRowItem>
          <span>two</span>
        </SwipeRowItem>
      </SwipeRow>,
    );
    const row = container.querySelector("ul");
    expect(row?.className).toContain("snap-x");
    expect(row?.className).toContain("[margin-inline:calc(-1*var(--rc-gutter))]");
    expect(row?.className).toContain("[padding-inline:var(--rc-gutter)]");
    const item = container.querySelector("li");
    expect(item?.className).toContain("basis-[40vw]");
  });
});

describe("product card photo", () => {
  const card = (
    <ProductCard
      locale="ar"
      href="/ar/product/x"
      title="آيفون 17 برو"
      price={419.9}
      stores={[{ name: "ويبي" }]}
      storeCount={1}
      imageSrc="/img/x-640.webp"
      imageAlt="آيفون 17 برو"
      fallbackSrc="/design/categories/phones.svg"
    />
  );

  it("paints the illustration in the server HTML, before the photo loads", () => {
    const { container } = render(card);
    const underlay = container.querySelector('img[aria-hidden="true"]');
    expect(underlay?.className).not.toContain("opacity-0");
  });

  it("hides the illustration once the real photo has decoded", () => {
    const { container } = render(card);
    const photo = container.querySelector('img[alt="آيفون 17 برو"]');
    expect(photo).not.toBeNull();
    fireEvent.load(photo as Element);
    const underlay = container.querySelector('img[aria-hidden="true"]');
    expect(underlay?.className).toContain("opacity-0");
  });
});
