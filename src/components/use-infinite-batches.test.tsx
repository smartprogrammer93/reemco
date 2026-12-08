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

/** Mount the cached first batch while the address asks for `page`. */
function mountWithPage(page: number) {
  return renderHook(() =>
    useInfiniteBatches({
      ...options,
      initialItems: [{ id: "card-1" }],
      initialPage: 1,
      initialTotal: page,
      initialHasMore: true,
    }),
  );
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
    // The key stays for a remount during the same return: a mount that is
    // replaced mid-rebuild must still find the place.
    expect(saved()).toBe("5000");
    // Scroll restoration is handed back to the browser afterwards.
    act(() => {
      vi.advanceTimersByTime(20_000);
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

  it("retries a failed rebuild batch instead of stranding the cached tree", async () => {
    window.history.replaceState(null, "", "/results?q=air+fryer&page=3");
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
    let page2Attempts = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const page = Number(new URL(String(input)).searchParams.get("page"));
      if (page === 2 && page2Attempts++ === 0) {
        return { ok: false, status: 503, json: async () => ({}) } as Response;
      }
      return {
        ok: true,
        json: async () => ({
          items: [{ id: `card-${page}` }],
          loadedThrough: page,
          hasMore: page < 3,
          total: 3,
        }),
      } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() =>
      useInfiniteBatches({
        ...options,
        initialItems: [{ id: "card-1" }],
        initialPage: 1,
        initialTotal: 3,
        initialHasMore: true,
      }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    // Page 2 failed once, was retried after the backoff, and page 3 followed.
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result.current.items.map((item) => item.id)).toEqual([
      "card-1",
      "card-2",
      "card-3",
    ]);
    expect(result.current.failed).toBe(false);
    vi.unstubAllGlobals();
  });

  it("re-requests the saved address from the server when the rebuild keeps failing", async () => {
    window.history.replaceState(null, "", "/results?q=air+fryer&page=3");
    window.sessionStorage.setItem("rc-scroll:/results?q=air+fryer&page=3", "6400");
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
    let page2Done = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const page = Number(new URL(String(input)).searchParams.get("page"));
      if (page === 2 && !page2Done) {
        page2Done = true;
        return {
          ok: true,
          json: async () => ({
            items: [{ id: "card-2" }],
            loadedThrough: 2,
            hasMore: true,
            total: 3,
          }),
        } as Response;
      }
      return { ok: false, status: 503, json: async () => ({}) } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);
    const failedFallback = vi.fn();
    window.addEventListener("rc-batches-rebuild-failed", failedFallback);

    mountWithPage(3);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
    });

    // Page 2 lands and rewrites the address to `?page=2`; page 3 then fails
    // four times. The fallback must request the saved `?page=3` address, not
    // the address the rebuild already moved to, and keep the offset there.
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(failedFallback).toHaveBeenCalledTimes(1);
    expect(window.location.search).toContain("page=2");
    expect(saved("rc-scroll:/results?q=air+fryer&page=3")).toBe("6400");
    window.removeEventListener("rc-batches-rebuild-failed", failedFallback);
    vi.unstubAllGlobals();
  });

  it("does not release the restore while a slow rebuild is still running", async () => {
    window.history.replaceState(null, "", "/results?q=air+fryer&page=2");
    window.sessionStorage.setItem("rc-scroll:/results?q=air+fryer&page=2", "6000");
    let docHeight = 2_000;
    Object.defineProperty(document.documentElement, "scrollHeight", {
      configurable: true,
      get: () => docHeight,
    });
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
    let releaseFetch: ((value: unknown) => void) | undefined;
    const fetchMock = vi.fn(
      () =>
        new Promise((resolve) => {
          releaseFetch = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const { result } = mountWithPage(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(25_000);
    });
    // The rebuild is still waiting on its first batch; the restore must stay
    // armed instead of handing scroll restoration back at 20 s.
    expect(window.history.scrollRestoration).toBe("manual");
    expect(result.current.items.map((item) => item.id)).toEqual(["card-1"]);

    await act(async () => {
      docHeight = 20_000;
      releaseFetch?.({
        ok: true,
        json: async () => ({
          items: [{ id: "card-2" }],
          loadedThrough: 2,
          hasMore: false,
          total: 2,
        }),
      });
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(result.current.items.map((item) => item.id)).toEqual([
      "card-1",
      "card-2",
    ]);
    expect(scrollY).toBe(6000);
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(window.history.scrollRestoration).toBe("auto");
    vi.unstubAllGlobals();
  });
});

/**
 * REEA-1850 — a sort or filter change is a soft navigation: the server sends a
 * new first batch, the grid stays mounted, and the pager must adopt the new
 * list instead of keeping the batches appended for the old sort. These pin the
 * contract the pager owns; the browser-level proof is the Playwright run
 * (EN/AR × 375/1440) against `/results`, `/c/phones` and the deals page.
 */
type Row = { id: string };

type ListProps = {
  base: string;
  endpoint: string;
  items: Row[];
  total?: number;
  hasMore?: boolean;
  page?: number;
};

function mountList(initialProps: ListProps) {
  return renderHook(
    (props: ListProps) =>
      useInfiniteBatches<Row>({
        initialItems: props.items,
        initialPage: props.page ?? 1,
        initialTotal: props.total ?? props.items.length,
        initialHasMore: props.hasMore ?? false,
        endpoint: props.endpoint,
        baseHref: props.base,
        locale: "en",
        idOf: (item) => item.id,
      }),
    { initialProps },
  );
}

const priceList: ListProps = {
  base: "/results?q=air%20fryer&sort=price",
  endpoint: "/api/listing?surface=results&q=air%20fryer&sort=price&l=en",
  items: [{ id: "old-1" }],
  total: 7,
  hasMore: true,
};

const priceDescList: ListProps = {
  base: "/results?q=air%20fryer&sort=price_desc",
  endpoint: "/api/listing?surface=results&q=air%20fryer&sort=price_desc&l=en",
  items: [{ id: "new-1" }, { id: "new-2" }],
  total: 30,
  hasMore: true,
};

describe("a changed list identity adopts the new server batch", () => {
  it("resets items, total, loaded-through, auto-loads and scroll on sort change", async () => {
    let pageNo = 1;
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        items: [{ id: `old-page-${++pageNo}` }],
        loadedThrough: pageNo,
        hasMore: true,
        total: 40,
      }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    const { result, rerender } = mountList(priceList);
    // Four automatic loads is the pager's whole budget: after them the old
    // list is manual-only, and the reset must hand the new list a fresh one.
    for (let load = 0; load < 4; load += 1) {
      await act(async () => {
        result.current.loadMore();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
    }
    expect(result.current.items.map((item) => item.id)).toEqual([
      "old-1",
      "old-page-2",
      "old-page-3",
      "old-page-4",
      "old-page-5",
    ]);
    expect(result.current.manualOnly).toBe(true);
    expect(result.current.nextHref).toBe("/results?q=air+fryer&sort=price&page=6");
    // The shopper is deep in the old list when they pick "Highest price".
    act(() => {
      setScroll(9000);
      vi.advanceTimersByTime(400);
      window.history.replaceState(null, "", priceDescList.base);
    });
    rerender(priceDescList);
    expect(result.current.items.map((item) => item.id)).toEqual(["new-1", "new-2"]);
    expect(result.current.total).toBe(30);
    expect(result.current.hasMore).toBe(true);
    expect(result.current.loading).toBe(false);
    expect(result.current.failed).toBe(false);
    expect(result.current.manualOnly).toBe(false);
    expect(result.current.nextHref).toBe("/results?q=air+fryer&sort=price_desc&page=2");
    // A new list starts where a fresh load of its address starts.
    expect(scrollY).toBe(0);
    vi.unstubAllGlobals();
  });

  it("aborts the old list's in-flight batch so it cannot append or rewrite the address", async () => {
    let release: ((value: unknown) => void) | undefined;
    const fetchMock = vi.fn(
      (_url: string, init: { signal?: AbortSignal }) =>
        new Promise((resolve) => {
          expect(init.signal).toBeInstanceOf(AbortSignal);
          release = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { result, rerender } = mountList(priceList);
    act(() => {
      result.current.loadMore();
    });
    expect(result.current.loading).toBe(true);
    const signal = fetchMock.mock.calls[0][1].signal as AbortSignal;
    window.history.replaceState(null, "", priceDescList.base);
    rerender(priceDescList);
    expect(signal.aborted).toBe(true);
    expect(result.current.loading).toBe(false);
    await act(async () => {
      release?.({
        ok: true,
        json: async () => ({ items: [{ id: "stale" }], loadedThrough: 2, hasMore: true, total: 9 }),
      });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.items.map((item) => item.id)).toEqual(["new-1", "new-2"]);
    expect(result.current.total).toBe(30);
    const address = new URL(window.location.href);
    expect(address.searchParams.get("sort")).toBe("price_desc");
    expect(address.searchParams.get("page")).toBeNull();
    vi.unstubAllGlobals();
  });

  it("keeps the appended batches when only the page (not the identity) changes", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ items: [{ id: "card-2" }], loadedThrough: 2, hasMore: false, total: 2 }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    const { result, rerender } = mountList({
      ...priceList,
      items: [{ id: "card-1" }],
      total: 2,
    });
    await act(async () => {
      result.current.loadMore();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.items.map((item) => item.id)).toEqual(["card-1", "card-2"]);
    rerender({ ...priceList, items: [{ id: "card-1" }], total: 2, hasMore: true, page: 2 });
    expect(result.current.items.map((item) => item.id)).toEqual(["card-1", "card-2"]);
    vi.unstubAllGlobals();
  });
});
