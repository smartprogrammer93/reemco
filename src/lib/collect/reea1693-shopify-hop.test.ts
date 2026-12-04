/**
 * REEA-1693 — lane Wibi at 18.2% weekly success on the served head.
 *
 * Every failing serve carried "The operation was aborted due to timeout": the
 * shared Shopify JSON hop never answered, and the shipped retry only covered a
 * 429/503, so a hung hop settled terminal. The fix presents the storefront's
 * own browser XHR identity and gives the one bounded retry the hung class too,
 * with the FIRST attempt capped at the single-hop window so the retry's answer
 * can still land inside the serve's tail. These tests pin that at the adapter.
 */
import { describe, expect, it } from "vitest";
import { COLLECTORS, SHOPIFY_XHR_HEADERS } from "@/lib/collect/live-search";

const wibi = COLLECTORS.find((c) => c.merchant === "Wibi");
if (!wibi) throw new Error("Wibi collector missing");

const suggestEnvelope = {
  resources: {
    results: {
      products: [
        {
          title: "Sony WF-1000XM5 Noise Cancelling Earbuds - Black",
          handle: "sony-wf-1000xm5-noise-cancelling-earbuds-black",
          vendor: "Sony",
          price: "55.900",
          variants: [{ price: "55.900", available: true }],
        },
      ],
    },
  },
};

function timeoutError(): DOMException {
  return new DOMException("The operation was aborted due to timeout", "TimeoutError");
}

/** A hop that never answers until its own attempt window aborts it — the
 *  measured served-head shape. */
function hangUntilAborted(init?: RequestInit): Promise<Response> {
  return new Promise<Response>((_resolve, reject) => {
    const signal = init?.signal;
    if (!signal) {
      setTimeout(() => reject(timeoutError()), 10_000);
      return;
    }
    if (signal.aborted) {
      reject(timeoutError());
      return;
    }
    signal.addEventListener("abort", () => reject(timeoutError()), { once: true });
  });
}

describe("REEA-1693 — the Shopify hop answers inside the lane window", () => {
  it("bounds ONE hung attempt and lets the single polite retry answer", async () => {
    const calls: string[] = [];
    const started = Date.now();
    const hits = await wibi!.collect("sony", (async (url: string, init?: RequestInit) => {
      calls.push(url);
      if (calls.length === 1) return await hangUntilAborted(init);
      return new Response(JSON.stringify(suggestEnvelope), {
        headers: { "content-type": "application/json" },
      });
    }) as never);
    const elapsed = Date.now() - started;
    expect(hits.length).toBe(1);
    expect(calls.length).toBe(2);
    // The first attempt may not spend the whole hop window: it is capped at
    // the single-hop timeout, so the retry still has room and the answer lands
    // before the serve's tail clock.
    expect(elapsed).toBeLessThan(8_000);
  }, 20_000);

  it("presents the storefront's browser XHR identity on the JSON hop", async () => {
    let headers: Record<string, string> = {};
    await wibi!.collect("sony", (async (_url: string, init?: RequestInit) => {
      headers = { ...(init?.headers as Record<string, string>) };
      return new Response(JSON.stringify(suggestEnvelope), {
        headers: { "content-type": "application/json" },
      });
    }) as never);
    expect(headers.accept).toBe("application/json");
    expect(headers["user-agent"]).toBe(SHOPIFY_XHR_HEADERS["user-agent"]);
    expect(headers["user-agent"]).toMatch(/Mozilla\/5\.0/);
    expect(headers["accept-language"]).toContain("en-US");
    expect(headers.referer).toBe("https://wibi.com.kw/");
  });

  it("does not re-ask the suggest hop when it answered a 4xx", async () => {
    const calls: string[] = [];
    await expect(
      wibi!.collect("sony", (async (url: string) => {
        calls.push(url);
        return new Response("not found", { status: 404 });
      }) as never),
    ).rejects.toThrow(/HTTP 404/);
    expect(calls.filter((u) => u.includes("suggest.json")).length).toBe(1);
  });
});
