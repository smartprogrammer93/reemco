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
    expect(row?.className).toContain("[margin-inline:calc(-1*var(--gutter-mobile))]");
    expect(row?.className).toContain("[padding-inline:var(--gutter-mobile)]");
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

describe("card badges", () => {
  it("names every visible badge in the card's accessible name", () => {
    const { container } = render(
      <ProductCard
        locale="en"
        href="/product/x"
        title="Acme Phone"
        price={10}
        stores={[{ name: "Xcite" }]}
        storeCount={1}
        imageAlt="Acme Phone"
        fallbackSrc="/design/categories/phones.svg"
        condition="pre-owned"
        accessory
        official
        deliveryToday
      />,
    );
    const link = container.querySelector("a[aria-label]");
    const label = link?.getAttribute("aria-label") ?? "";
    expect(label).toContain("Pre-owned");
    expect(label).toContain("Accessory");
    expect(label).toContain("Official agent");
    expect(label).toContain("Delivery today");
  });

  it("speaks the out-of-stock badge too", () => {
    const { container } = render(
      <ProductCard
        locale="en"
        href="/product/x"
        title="Acme Phone"
        price={10}
        stores={[{ name: "Xcite" }]}
        storeCount={1}
        imageAlt="Acme Phone"
        fallbackSrc="/design/categories/phones.svg"
        outOfStock
      />,
    );
    expect(container.querySelector("a[aria-label]")?.getAttribute("aria-label")).toContain("Out of stock");
  });
});
