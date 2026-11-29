// @vitest-environment jsdom
/**
 * REEA-1361 (Mizan §3.10) — the share sheet/popover contract.
 *
 * The old WhatsApp-only anchor is replaced by a dialog menu: a 40x40 trigger
 * with `aria-haspopup="dialog"`/`aria-expanded`, a `role=dialog` panel labelled
 * by its title, Copy link (Clipboard API + aria-live confirmation), WhatsApp,
 * X, a native-share row when `navigator.share` exists, Escape close + focus
 * restore and a Tab trap. The no-JS plain anchor list rides `<noscript>`.
 *
 * jsdom has no `showModal()`, so the component's documented `open`-attribute
 * fallback is what these runs exercise; the browser path is the same React
 * state machine plus the native top-layer call.
 */
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ShareMenu from "@/components/ShareMenu";
import { markPageViewCounted, resetPageViewAck } from "@/lib/page-view-ack";
import { trackEvent } from "@/lib/telemetry";
import type { NormalizedProduct } from "@/types/product";

vi.mock("@/lib/telemetry", () => ({ trackEvent: vi.fn(), trackEvents: vi.fn() }));

afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
  resetPageViewAck();
  vi.restoreAllMocks();
});

beforeEach(() => {
  Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
  Object.defineProperty(navigator, "share", { value: undefined, configurable: true });
});

function product(): NormalizedProduct {
  return {
    productId: "apple-iphone15",
    title: "Apple iPhone 15, 128GB",
    brand: "Apple",
    offers: [
      { merchant: "Xcite", price: 204.9, currency: "KWD", url: "https://xcite.example/p", inStock: true },
      { merchant: "Yousifi", price: 205.9, currency: "KWD", url: "https://yousifi.example/p", inStock: true },
      { merchant: "Eureka", price: 239.9, currency: "KWD", url: "https://eureka.example/p", inStock: true },
    ],
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: "2026-11-27T00:00:00.000Z",
  };
}

const ORIGIN = "https://ns539626.ip-144-217-72.net";

function openMenu(getByRole: ReturnType<typeof render>["getByRole"]) {
  const trigger = getByRole("button", { name: "Share" });
  fireEvent.click(trigger);
  return trigger;
}

describe("REEA-1361 — trigger semantics", () => {
  it("is a 40x40-classed button with aria-haspopup=dialog and aria-expanded", () => {
    const { getByRole } = render(
      <ShareMenu product={product()} query="iphone 15" origin={ORIGIN} locale="en" variant="pdp" />,
    );
    const trigger = getByRole("button", { name: "Share" });
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.getAttribute("aria-controls")).toBeTruthy();
    expect(trigger.className).toContain("rc-share-trigger");
    expect(trigger.className).toContain("rc-share-trigger--pdp");
    expect(trigger.getAttribute("data-share-trigger")).toBe("true");
  });

  it("loading: aria-disabled and the loading accessible name; click does not open", () => {
    const { getByRole, baseElement } = render(
      <ShareMenu product={product()} origin={ORIGIN} locale="en" variant="card" loading />,
    );
    const trigger = getByRole("button", { name: "Share when prices load" });
    expect(trigger.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(trigger);
    const dialog = baseElement.querySelector("dialog");
    expect(dialog?.hasAttribute("open")).toBe(false);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });
});

describe("REEA-1361 — open sheet/popover", () => {
  it("clicking opens a role=dialog aria-modal panel labelled by its 8px mono title", () => {
    const { getByRole, baseElement } = render(
      <ShareMenu product={product()} query="iphone 15" origin={ORIGIN} locale="en" variant="card" />,
    );
    const trigger = openMenu(getByRole);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const dialog = baseElement.querySelector("dialog");
    expect(dialog?.getAttribute("role")).toBe("dialog");
    expect(dialog?.getAttribute("aria-modal")).toBe("true");
    const labelledBy = dialog?.getAttribute("aria-labelledby") ?? "";
    expect(labelledBy).toBeTruthy();
    const title = document.getElementById(labelledBy);
    expect(title?.textContent).toBe("SHARE THIS COMPARISON");
    expect(title?.className).toContain("rc-share-title");
  });

  it("carries the sheet anatomy: grabber, LIVE LINK rows (>=3), reopen note", () => {
    const { getByRole, baseElement } = render(
      <ShareMenu product={product()} query="iphone 15" origin={ORIGIN} locale="en" variant="card" />,
    );
    openMenu(getByRole);
    expect(baseElement.querySelector(".rc-share-grabber")).toBeTruthy();
    const rows = baseElement.querySelectorAll(".rc-share-row");
    expect(rows.length).toBeGreaterThanOrEqual(3);
    const text = baseElement.textContent ?? "";
    expect(text).toContain("Copy link");
    expect(text).toContain("WhatsApp");
    expect(text).toContain("X");
    expect(text).toContain("LIVE LINK");
    expect(text).toContain("Shared links reopen with a fresh live collection.");
  });

  it("WhatsApp row keeps the server-rendered wa.me payload; X row is a real intent link", () => {
    const { getByRole, baseElement } = render(
      <ShareMenu product={product()} query="iphone 15" origin={ORIGIN} locale="en" variant="card" />,
    );
    openMenu(getByRole);
    const wa = baseElement.querySelector<HTMLAnchorElement>("[data-share-whatsapp]");
    expect(wa?.getAttribute("href")).toMatch(/^https:\/\/wa\.me\/\?text=/);
    expect(wa?.getAttribute("target")).toBe("_blank");
    expect(wa?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(wa?.getAttribute("data-share-message")).toContain("Apple iPhone 15, 128GB");
    expect(wa?.getAttribute("data-share-message")).toContain(`${ORIGIN}/product/apple-iphone15?q=iphone%2015`);
    const x = baseElement.querySelector<HTMLAnchorElement>('a[href^="https://x.com/intent/post"]');
    expect(x).toBeTruthy();
    expect(x?.getAttribute("href")).toContain(encodeURIComponent(`${ORIGIN}/product/apple-iphone15?q=iphone%2015`));
  });

  it("Arabic: RTL copy, AR title and the locale-prefixed canonical link", () => {
    const { getByRole, baseElement } = render(
      <ShareMenu product={product()} origin={ORIGIN} locale="ar" variant="pdp" />,
    );
    const trigger = getByRole("button", { name: "مشاركة" });
    fireEvent.click(trigger);
    expect(baseElement.textContent).toContain("شارك هذه المقارنة");
    expect(baseElement.textContent).toContain("انسخ الرابط");
    expect(baseElement.textContent).toContain("الروابط المشاركة تُفتح بجمع مباشر جديد.");
    const wa = baseElement.querySelector<HTMLAnchorElement>("[data-share-whatsapp]");
    expect(wa?.getAttribute("data-share-message")).toContain(`${ORIGIN}/ar/product/apple-iphone15`);
  });
});

describe("REEA-1361 — copy link", () => {
  it("writes the canonical locale-aware URL and announces the confirmation", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const { getByRole, baseElement } = render(
      <ShareMenu product={product()} query="iphone 15" origin={ORIGIN} locale="en" variant="card" />,
    );
    openMenu(getByRole);
    const copy = baseElement.querySelector<HTMLButtonElement>(".rc-share-row-copy");
    expect(copy).toBeTruthy();
    fireEvent.click(copy as HTMLButtonElement);
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(`${ORIGIN}/product/apple-iphone15?q=iphone%2015`),
    );
    const toast = baseElement.querySelector('[data-share-toast]');
    expect(toast?.getAttribute("role")).toBe("status");
    expect(toast?.getAttribute("aria-live")).toBe("polite");
    await waitFor(() => expect(toast?.textContent).toBe("Link copied. Prices stay live at the link."));
  });

  it("AR copy writes /ar/product/<id>", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const { getByRole, baseElement } = render(
      <ShareMenu product={product()} origin={ORIGIN} locale="ar" variant="pdp" />,
    );
    fireEvent.click(getByRole("button", { name: "مشاركة" }));
    fireEvent.click(baseElement.querySelector(".rc-share-row-copy") as HTMLButtonElement);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${ORIGIN}/ar/product/apple-iphone15`));
  });

  it("clipboard rejection reveals a selectable URL fallback (no dead end)", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
      configurable: true,
    });
    const { getByRole, baseElement } = render(
      <ShareMenu product={product()} origin={ORIGIN} locale="en" variant="card" />,
    );
    openMenu(getByRole);
    fireEvent.click(baseElement.querySelector(".rc-share-row-copy") as HTMLButtonElement);
    const output = await waitFor(() => {
      const el = baseElement.querySelector("output");
      expect(el).toBeTruthy();
      return el as HTMLOutputElement;
    });
    expect(output.textContent).toContain("Couldn't copy");
    expect(output.textContent).toContain(`${ORIGIN}/product/apple-iphone15`);
    await waitFor(() =>
      expect(window.getSelection()?.toString()).toBe(`${ORIGIN}/product/apple-iphone15`),
    );
  });
});

describe("REEA-1361 — native share path", () => {
  it("adds a native-share row after mount when navigator.share exists and invokes it", async () => {
    const shareFn = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "share", { value: shareFn, configurable: true });
    const { getByRole, baseElement } = render(
      <ShareMenu product={product()} query="iphone 15" origin={ORIGIN} locale="en" variant="card" />,
    );
    openMenu(getByRole);
    const native = await waitFor(() => {
      const el = baseElement.querySelector<HTMLButtonElement>(".rc-share-row-native");
      expect(el).toBeTruthy();
      return el as HTMLButtonElement;
    });
    fireEvent.click(native);
    await waitFor(() =>
      expect(shareFn).toHaveBeenCalledWith({
        title: "Apple iPhone 15, 128GB",
        text: "Kuwait price check",
        url: `${ORIGIN}/product/apple-iphone15?q=iphone%2015`,
      }),
    );
  });

  it("falls back to copying the link when native share rejects (non-abort)", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    Object.defineProperty(navigator, "share", {
      value: vi.fn().mockRejectedValue(new Error("not supported")),
      configurable: true,
    });
    const { getByRole, baseElement } = render(
      <ShareMenu product={product()} origin={ORIGIN} locale="en" variant="card" />,
    );
    openMenu(getByRole);
    const native = await waitFor(() => {
      const el = baseElement.querySelector<HTMLButtonElement>(".rc-share-row-native");
      expect(el).toBeTruthy();
      return el as HTMLButtonElement;
    });
    fireEvent.click(native);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${ORIGIN}/product/apple-iphone15`));
  });
});

describe("REEA-1361 — dismissal, focus trap and focus restore", () => {
  it("Escape closes the dialog and returns focus to the trigger", async () => {
    const { getByRole, baseElement } = render(
      <ShareMenu product={product()} origin={ORIGIN} locale="en" variant="card" />,
    );
    const trigger = openMenu(getByRole);
    const dialog = baseElement.querySelector("dialog") as HTMLDialogElement;
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(dialog.hasAttribute("open")).toBe(false));
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
  });

  it("scrim/backdrop click closes the dialog", async () => {
    const { getByRole, baseElement } = render(
      <ShareMenu product={product()} origin={ORIGIN} locale="en" variant="card" />,
    );
    openMenu(getByRole);
    const dialog = baseElement.querySelector("dialog") as HTMLDialogElement;
    fireEvent.click(dialog);
    await waitFor(() => expect(dialog.hasAttribute("open")).toBe(false));
  });

  it("Tab wraps from the last action to the first focusable while open", async () => {
    const { getByRole, baseElement } = render(
      <ShareMenu product={product()} origin={ORIGIN} locale="en" variant="card" />,
    );
    openMenu(getByRole);
    const dialog = baseElement.querySelector("dialog") as HTMLDialogElement;
    const focusables = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    );
    const last = focusables[focusables.length - 1];
    last.focus();
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(document.activeElement).toBe(focusables[0]);
    // Shift+Tab from the first wraps to the last.
    focusables[0].focus();
    fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  it("swipe-down dismisses the sheet", async () => {
    const { getByRole, baseElement } = render(
      <ShareMenu product={product()} origin={ORIGIN} locale="en" variant="card" />,
    );
    openMenu(getByRole);
    const dialog = baseElement.querySelector("dialog") as HTMLDialogElement;
    const sheet = baseElement.querySelector(".rc-share-sheet") as HTMLElement;
    fireEvent.touchStart(sheet, { touches: [{ clientY: 100 }] });
    fireEvent.touchEnd(sheet, { changedTouches: [{ clientY: 180 }] });
    await waitFor(() => expect(dialog.hasAttribute("open")).toBe(false));
  });
});

describe("REEA-1361 — no-JS plain anchor list", () => {
  it("ships WhatsApp and X anchors inside <noscript>", () => {
    const { baseElement } = render(
      <ShareMenu product={product()} query="iphone 15" origin={ORIGIN} locale="en" variant="card" />,
    );
    const noscript = baseElement.querySelector("noscript");
    expect(noscript).toBeTruthy();
    const html = noscript?.innerHTML ?? "";
    expect(html).toContain("rc-share-nojs");
    expect(html).toContain("wa.me");
    expect(html).toContain("x.com/intent/post");
  });
});

describe("REEA-1361 — telemetry", () => {
  it("fires the type-only share_whatsapp counter on the WhatsApp row", () => {
    // REEA-1396 — the click is only counted on a page that counted a page
    // view; the beacon latches that before any shopper can interact.
    markPageViewCounted();
    const { getByRole, baseElement } = render(
      <ShareMenu product={product()} query="iphone 15" origin={ORIGIN} locale="en" variant="card" />,
    );
    openMenu(getByRole);
    const wa = baseElement.querySelector<HTMLAnchorElement>("[data-share-whatsapp]");
    fireEvent.click(wa as HTMLAnchorElement);
    expect(trackEvent).toHaveBeenCalledTimes(1);
    expect(trackEvent).toHaveBeenCalledWith({ type: "share_whatsapp" });
  });

  it("does NOT count a share click when the page never counted a page view (REEA-1396)", () => {
    resetPageViewAck();
    const { getByRole, baseElement } = render(
      <ShareMenu product={product()} query="iphone 15" origin={ORIGIN} locale="en" variant="card" />,
    );
    openMenu(getByRole);
    const wa = baseElement.querySelector<HTMLAnchorElement>("[data-share-whatsapp]");
    fireEvent.click(wa as HTMLAnchorElement);
    expect(trackEvent).not.toHaveBeenCalled();
  });
});
