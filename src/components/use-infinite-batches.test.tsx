// @vitest-environment jsdom
/**
 * REEA-1849 — Back must return the shopper to their place in a grown list.
 *
 * The browser-level proof is `scripts/back-scroll-check.mjs` (Chromium, EN/AR
 * × 375/1440, results and category). This test pins the contract the pager
 * owns, because those behaviours are easy to break in a refactor and invisible
 * until a shopper loses eight screens:
 *
 *  - the resting offset is remembered for the exact address, and a tap that
 *    scrolls a card under the pointer does not overwrite the place the shopper
 *    was reading;
 *  - a returning document scrolls to that offset only once the restored
 *    batches give it enough height, with `history.scrollRestoration` taken
 *    over while it does;
 *  - a client-side Back that mounts the router's cached first batch rebuilds
 *    the `?page=N` batches before the offset can be applied;
 *  - pagehide and a hidden tab flush the resting offset, so a full-document
 *    navigation cannot lose it.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useInfiniteBatches } from "@/components/infinite/use-infinite-batches";

let scrollY = 0;

function setScroll(y: number) {
  scrollY = y;
  window.dispatchEvent(new Event("scroll"));
}

const options = {
  initialItems: [{ id: "card-1" }],
  initialPage: 1,
  initialTotal: 1,
  initialHasMore: false,
  endpoint: "/api/listing",
  baseHref: "/results?q=air%20fryer",
  locale: "en" as const,
  idOf: (item: { id: string }) => item.id,
};

function mount() {
  return renderHook(() => useInfiniteBatches(options));
}

function saved(key = "rc-scroll:/") {
  return window.sessionStorage.getItem(key);
}

beforeEach(() => {
  vi.useFakeTimers();
  scrollY = 0;
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  Object.defineProperty(window, "scrollY", { configurable: true, get: () => scrollY });
  Object.defineProperty(window, "innerHeight", { configurable: true, get: () => 800 });
  Object.defineProperty(window, "scrollTo", {
    configurable: true,
    value: (_x: number, y: number) => {
      scrollY = y;
      window.dispatchEvent(new Event("scroll"));
    },
  });
  Object.defineProperty(document.documentElement, "scrollHeight", {
    configurable: true,
    get: () => 20_000,
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Back restores the place in a grown list", () => {
  it("remembers the resting offset for the address and puts it back on return", () => {
    window.sessionStorage.setItem("rc-scroll:/", "5000");
    const { unmount } = mount();
    // The restore takes over the browser's own scroll restoration.
    expect(window.history.scrollRestoration).toBe("manual");
    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(scrollY).toBe(5000);
    // The key is consumed: one restore per leave.
    expect(saved()).toBeNull();
    // Scroll restoration is handed back to the browser afterwards.
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(window.history.scrollRestoration).toBe("auto");
    unmount();
  });

  it("does not scroll against a document that is shorter than the saved offset", () => {
    Object.defineProperty(document.documentElement, "scrollHeight", {
      configurable: true,
      get: () => 2_000,
    });
    window.sessionStorage.setItem("rc-scroll:/", "5000");
    mount();
    act(() => {
      vi.advanceTimersByTime(2_400);
    });
    // 2,000 - 800 = 1,200 reachable: the clamp must not be recorded as the
    // shopper's place.
    expect(scrollY).toBe(0);
  });

  it("writes the resting offset once scrolling settles", () => {
    mount();
    act(() => {
      setScroll(5000);
      vi.advanceTimersByTime(400);
    });
    expect(saved()).toBe("5000");
  });

  it("keeps the resting offset when a tap scrolls a card under the pointer", () => {
    const link = document.createElement("a");
    link.href = "/product/card-31";
    link.addEventListener("click", (event) => event.preventDefault());
    document.body.appendChild(link);
    mount();
    act(() => {
      setScroll(5000);
      vi.advanceTimersByTime(400);
    });
    expect(saved()).toBe("5000");
    // Playwright's scrollIntoView / a focused link moves the page, then the
    // tap starts a navigation that takes longer than the settle timer.
    act(() => {
      link.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
      link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      setScroll(2616);
      vi.advanceTimersByTime(400);
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(saved()).toBe("5000");
    link.remove();
  });

  it("flushes the shopper's own scroll when a card is tapped right after", () => {
    const link = document.createElement("a");
    link.href = "/product/card-31";
    link.addEventListener("click", (event) => event.preventDefault());
    document.body.appendChild(link);
    mount();
    act(() => {
      window.dispatchEvent(new Event("wheel"));
      setScroll(5000);
      vi.advanceTimersByTime(200);
      link.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    });
    // The settle had not run yet, but the shopper really scrolled, so the tap
    // must keep that place rather than the older one.
    expect(saved()).toBe("5000");
    link.remove();
  });

  it("keys the offset by the loaded URL, so the returned batches match", () => {
    mount();
    act(() => {
      window.history.replaceState(null, "", "/results?q=air+fryer&page=4");
      setScroll(7200);
      vi.advanceTimersByTime(400);
    });
    expect(saved("rc-scroll:/results?q=air+fryer&page=4")).toBe("7200");
  });

  it("flushes the resting offset when the tab is hidden", () => {
    mount();
    act(() => {
      setScroll(5000);
      vi.advanceTimersByTime(400);
    });
    act(() => {
      setScroll(6100);
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(saved()).toBe("5000");
  });

  it("rebuilds the pages the URL asks for when a client-side Back mounts the first batch", async () => {
    window.history.replaceState(null, "", "/results?q=air+fryer&page=4");
    class NoopObserver {
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    vi.stubGlobal("IntersectionObserver", NoopObserver);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 0;
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const page = Number(new URL(String(input)).searchParams.get("page"));
      return {
        ok: true,
        json: async () => ({
          items: [{ id: `card-${page}` }],
          loadedThrough: page,
          hasMore: page < 4,
          total: 4,
        }),
      } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() =>
      useInfiniteBatches({
        ...options,
        initialItems: [{ id: "card-1" }],
        initialPage: 1,
        initialTotal: 4,
        initialHasMore: true,
      }),
    );
    await act(async () => {
      for (let i = 0; i < 12; i += 1) await Promise.resolve();
    });

    // The cached tree mounts with page 1; the pager fetches pages 2..4 from
    // the address before the restore can measure the grown height.
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result.current.items.map((item) => item.id)).toEqual([
      "card-1",
      "card-2",
      "card-3",
      "card-4",
    ]);
    expect(result.current.hasMore).toBe(false);
    vi.unstubAllGlobals();
  });
});
