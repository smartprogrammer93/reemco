// @vitest-environment jsdom
/**
 * The shopper's own lists and the PDP price alert, at the component level.
 *
 * These pin the behaviours a screenshot cannot: the heart reports its state to
 * assistive tech, a fifth compare is refused with a reason instead of being
 * silently dropped, the wishlist never claims "nothing saved" on the server
 * render, and the alert control talks to the real subscription API (including
 * the honest message when this host cannot run alerts).
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AlertButton, CompareButton, SaveButton } from "@/components/ds";
import WishlistBody from "@/components/shopper/WishlistBody";
import CompareBody from "@/components/shopper/CompareBody";
import { LISTS_STORAGE_KEY, type SavedProduct } from "@/lib/shopper-list";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function item(id: string, overrides: Partial<SavedProduct> = {}): SavedProduct {
  return {
    id,
    title: `Samsung Galaxy ${id}`,
    href: `/product/${id}`,
    price: 429.9,
    storeCount: 7,
    fallbackSrc: "/design/categories/phones.svg",
    ...overrides,
  };
}

function seed(lists: { wishlist?: SavedProduct[]; compare?: SavedProduct[] }) {
  window.localStorage.setItem(
    LISTS_STORAGE_KEY,
    JSON.stringify({ wishlist: lists.wishlist ?? [], compare: lists.compare ?? [] }),
  );
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SaveButton", () => {
  it("is a separate pressed-state control, not a second link", () => {
    render(<SaveButton locale="en" item={item("a")} />);
    const button = screen.getByRole("button", { name: /save samsung galaxy a to your wishlist/i });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(button);
    expect(
      screen.getByRole("button", { name: /remove samsung galaxy a from your wishlist/i }).getAttribute(
        "aria-pressed",
      ),
    ).toBe("true");
    expect(JSON.parse(window.localStorage.getItem(LISTS_STORAGE_KEY)!).wishlist).toHaveLength(1);
  });

  it("speaks Arabic when the document is Arabic", () => {
    render(<SaveButton locale="ar" item={item("a")} />);
    expect(screen.getByRole("button", { name: /احفظ/i }).getAttribute("aria-pressed")).toBe("false");
  });
});

describe("CompareButton", () => {
  it("refuses a fifth product and explains why", () => {
    seed({ compare: ["1", "2", "3", "4"].map((id) => item(id)) });
    render(<CompareButton locale="en" item={item("5")} />);
    const button = screen.getByRole("button", { name: /add samsung galaxy 5 to the compare table/i });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(button.textContent).toContain("Compare is full");
    expect(button.getAttribute("title")).toContain("up to 4");
  });

  it("toggles in and out when there is room", () => {
    render(<CompareButton locale="en" item={item("a")} />);
    const button = screen.getByRole("button", { name: /add samsung galaxy a to the compare table/i });
    fireEvent.click(button);
    expect(
      screen.getByRole("button", { name: /remove samsung galaxy a from the compare table/i }).getAttribute(
        "aria-pressed",
      ),
    ).toBe("true");
  });
});

describe("wishlist and compare screens", () => {
  it("never claims an empty wishlist on the server render", () => {
    const html = renderToString(<WishlistBody locale="en" />);
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain("Nothing saved yet.");
  });

  it("paints the saved products once the device list is available", async () => {
    seed({ wishlist: [item("a"), item("b")] });
    render(<WishlistBody locale="en" />);
    await waitFor(() => expect(screen.getByText("Samsung Galaxy a")).toBeTruthy());
    expect(screen.getByText("Samsung Galaxy b")).toBeTruthy();
    expect(screen.getByText(/Saved on this device\. 2 products\./)).toBeTruthy();
  });

  it("re-reads the current price and states the change since saving", async () => {
    seed({ wishlist: [item("a", { price: 429.9 })] });
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          json: async () => ({ prices: { a: { total: 399.9, storeCount: 7 } } }),
        }),
      ),
    );
    render(<WishlistBody locale="en" />);
    await waitFor(() => expect(screen.getByText(/Down KD 30\.000 since you saved it/)).toBeTruthy());
    expect(screen.getByText("KD 399.900")).toBeTruthy();
    expect(screen.getByText(/Saved on this device\. 1 product\./)).toBeTruthy();
  });

  it("keeps the saved price and says so when the check fails", async () => {
    seed({ wishlist: [item("a", { price: 429.9 })] });
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("offline"))));
    render(<WishlistBody locale="en" />);
    await waitFor(() =>
      expect(
        screen.getByText(/Couldn't check the price just now — showing the saved price/),
      ).toBeTruthy(),
    );
    expect(screen.getByText("KD 429.900")).toBeTruthy();
  });

  it("shows the empty state with one next action when nothing is saved", async () => {
    render(<WishlistBody locale="en" />);
    await waitFor(() => expect(screen.getByText("Nothing saved yet.")).toBeTruthy());
    expect(screen.getByRole("link", { name: "Browse products" })).toBeTruthy();
  });

  it("lays the compare table out with one column per product and a row per fact", async () => {
    seed({ compare: [item("a"), item("b", { official: true, deliveryToday: true })] });
    render(<CompareBody locale="en" />);
    await waitFor(() => expect(screen.getByText("Samsung Galaxy a")).toBeTruthy());
    expect(screen.getAllByRole("columnheader")).toHaveLength(3); // label column + 2 products
    expect(screen.getByText("Lowest price")).toBeTruthy();
    expect(screen.getAllByText("KD 429.900").length).toBeGreaterThan(0);
    expect(screen.getByText("Official agent")).toBeTruthy();
  });

  it("keeps the compare table to four columns and says the table is full", async () => {
    seed({ compare: ["1", "2", "3", "4"].map((id) => item(id)) });
    render(<CompareBody locale="en" />);
    await waitFor(() => expect(screen.getByText("Samsung Galaxy 1")).toBeTruthy());
    expect(screen.getAllByRole("columnheader")).toHaveLength(5);
    expect(screen.getByText(/The table holds 4 products/)).toBeTruthy();
  });
});

describe("AlertButton", () => {
  it("creates a real subscription and reports what to do next", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, status: "pending", confirmEmailSent: true }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    render(<AlertButton locale="en" product="sku-1" variant="outline" />);
    fireEvent.click(screen.getByRole("button", { name: "Create alert" }));
    fireEvent.change(screen.getByLabelText("Your email"), { target: { value: "shopper@example.com" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Create alert" }));
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/alerts",
      expect.objectContaining({ method: "POST" }),
    );
    const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
    const body = JSON.parse(String(calls[0][1].body));
    expect(body).toMatchObject({ product: "sku-1", email: "shopper@example.com", kind: "any_drop" });
    await waitFor(() => expect(screen.getByText("Alert created")).toBeTruthy());
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
  });

  it("rejects a bad address before calling the API and keeps what was typed", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<AlertButton locale="en" product="sku-1" />);
    fireEvent.click(screen.getByRole("button", { name: "Create alert" }));
    fireEvent.change(screen.getByLabelText("Your email"), { target: { value: "not-an-email" } });
    fireEvent.click(screen.getByRole("button", { name: "Create alert" }));
    expect(screen.getByRole("alert").textContent).toContain("Enter an email address");
    expect((screen.getByLabelText("Your email") as HTMLInputElement).value).toBe("not-an-email");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says alerts are unavailable when the host cannot run them", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 503,
        json: async () => ({ ok: false, error: "REEMCO_ALERT_TOKEN_SECRET is not set" }),
      })),
    );
    render(<AlertButton locale="en" product="sku-1" />);
    fireEvent.click(screen.getByRole("button", { name: "Create alert" }));
    fireEvent.change(screen.getByLabelText("Your email"), { target: { value: "shopper@example.com" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Create alert" }));
    });
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("aren’t available right now"),
    );
  });
});
