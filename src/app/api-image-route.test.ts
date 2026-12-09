/**
 * REEA-1128 — same-origin retailer image proxy.
 *
 * Pins the REEA-1118 guardrail ("no console errors on the results page"): the
 * route answers 200 in EVERY case — the image when the upstream resolves, a
 * neutral category glyph when it does not — so a shopper's browser can never
 * render a broken-image icon or log `Failed to load resource: 403`.
 *
 * Also pins the two behaviours that make the cold miss survivable: the
 * measured 403 is retried, and a resolved image is cached in-process so a
 * burst of cards (or the next shopper) does not re-pay the upstream hop.
 *
 * And the public-route hardening: `u` is confined to the store CDN allowlist,
 * the host must resolve to a public address, redirects are re-checked against
 * both, and an upstream SVG is refused.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "@/app/api/image/route";

// The route resolves the host before dialling; tests stay offline by answering
// the resolver themselves. `node:dns/promises` is what src/lib/images/url.ts
// imports, so mocking it covers the real guard code.
const dnsLookup = vi.hoisted(() => vi.fn());
vi.mock("node:dns/promises", () => ({ lookup: dnsLookup }));

const PUBLIC = [{ address: "151.101.1.91", family: 4 }];
const PRIVATE = [{ address: "10.0.0.5", family: 4 }];

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);

function request(raw?: string): NextRequest {
  const qs = raw === undefined ? "" : `?u=${encodeURIComponent(raw)}`;
  return new NextRequest(`https://ns539626.ip-144-217-72.net/api/image${qs}`);
}

function imageResponse(bytes: Uint8Array = PNG_BYTES, type = "image/png"): Response {
  // A fresh ArrayBuffer is a valid BodyInit under the DOM lib typing (a plain
  // Uint8Array<ArrayBufferLike> is not).
  const body = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(body).set(bytes);
  return new Response(body, { status: 200, headers: { "content-type": type } });
}

beforeEach(() => {
  dnsLookup.mockReset();
  dnsLookup.mockResolvedValue(PUBLIC);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("REEA-1128 — a resolved upstream image is served from our origin", () => {
  it("returns the bytes with an image content-type and a long-lived cache", async () => {
    const fetchMock = vi.fn(async () => imageResponse());
    vi.stubGlobal("fetch", fetchMock);
    const url = "https://cdn.shopify.com/s/files/1/0999/0001/files/served-once.png?v=1";
    const res = await GET(request(url));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toContain("immutable");
    // A real photo is not a miss: ProxyRetryImage must not re-request it.
    expect(res.headers.get("x-reea-image")).toBeNull();
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG_BYTES);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // The browser identity the retailer CDN expects, never a bare fetch default.
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(String(init.headers && (init.headers as Record<string, string>)["user-agent"])).toContain(
      "Mozilla/5.0",
    );
  });

  it("serves a cached image without a second upstream hop (burst de-dupe)", async () => {
    const fetchMock = vi.fn(async () => imageResponse(PNG_BYTES, "image/jpeg"));
    vi.stubGlobal("fetch", fetchMock);
    const url = "https://cdn.shopify.com/s/files/1/0999/0002/files/cached.webp?v=2";
    const first = await GET(request(url));
    expect(first.status).toBe(200);
    const second = await GET(request(url));
    expect(second.status).toBe(200);
    expect(second.headers.get("content-type")).toBe("image/jpeg");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("REEA-1128 — the measured cold-miss 403 is retried, then degrades to 200", () => {
  it("retries a 403 and serves the image once the upstream warms", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("nope", { status: 403 }))
      .mockResolvedValueOnce(new Response("nope", { status: 403 }))
      .mockResolvedValueOnce(imageResponse(PNG_BYTES, "image/jpeg"));
    vi.stubGlobal("fetch", fetchMock);
    const res = await GET(request("https://cdn.shopify.com/s/files/1/0999/0003/files/cold.jpg?v=3"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it("a permanent 403 answers 200 with the neutral glyph — never a broken image", async () => {
    const fetchMock = vi.fn(async () => new Response("nope", { status: 403 }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await GET(request("https://cdn.shopify.com/s/files/1/0999/0004/files/dead.jpg?v=4"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("image/svg+xml");
    // Short TTL: the next page load retries instead of pinning the miss.
    expect(res.headers.get("cache-control")).toContain("max-age=30");
    // ProxyRetryImage's miss contract: a 1x1-intrinsic SVG is the only signal
    // an <img> can read (it cannot see the content-type or the header).
    expect(res.headers.get("x-reea-image")).toBe("miss");
    const body = await res.text();
    expect(body).toContain("<svg");
    expect(body).toContain('width="1"');
    expect(body).toContain('height="1"');
  });

  it("a network throw is retried and degrades to the glyph, still 200", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("ECONNRESET");
    });
    vi.stubGlobal("fetch", fetchMock);
    const res = await GET(request("https://cdn.shopify.com/s/files/1/0999/0005/files/reset.jpg?v=5"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("image/svg+xml");
  });
});

describe("REEA-1128 — bad input is a real 400, never a silent 200", () => {
  it("a missing `u` answers 400 with the glyph body, without fetching", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const res = await GET(request());
    expect(res.status).toBe(400);
    expect(res.headers.get("content-type")).toContain("image/svg+xml");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a private-host `u` is refused with 400, without fetching (SSRF guard)", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const res = await GET(request("https://127.0.0.1/secret.png"));
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("an upstream answer that is not an image is a miss, not a mislabelled body", async () => {
    const fetchMock = vi.fn(async () => new Response("<html>blocked</html>", {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await GET(request("https://cdn.shopify.com/s/files/1/0999/0006/files/html.jpg?v=6"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("image/svg+xml");
  });
});

describe("public-route hardening — the `u` allowlist", () => {
  it("refuses an https URL on a host that is not a store image host, without fetching", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    // The frontend review's reproduction: a Wikimedia SVG used to be proxied.
    const res = await GET(
      request("https://upload.wikimedia.org/wikipedia/commons/4/4a/SVG_logo.svg"),
    );
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a non-default TLS port on an allowed host", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const res = await GET(request("https://cdn.shopify.com:8443/s/files/1/a.png"));
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses an allowlisted host that resolves to a private address, without fetching", async () => {
    dnsLookup.mockResolvedValue(PRIVATE);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const res = await GET(request("https://cdn.shopify.com/s/files/1/0999/0007/files/private.png"));
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses an allowlisted host whose DNS lookup fails (fail closed)", async () => {
    dnsLookup.mockRejectedValue(new Error("ENOTFOUND"));
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const res = await GET(request("https://cdn.shopify.com/s/files/1/0999/0008/files/nodns.png"));
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses an upstream SVG instead of re-serving it same-origin for a year", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
        { status: 200, headers: { "content-type": "image/svg+xml" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const res = await GET(request("https://cdn.shopify.com/s/files/1/0999/0009/files/logo.svg"));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-reea-image")).toBe("miss");
    expect(res.headers.get("cache-control")).toContain("max-age=30");
    const body = await res.text();
    expect(body).not.toContain("<script");
  });
});

describe("SSRF guard — redirects are re-validated and the body cap is enforced while streaming", () => {
  it("follows an allowlisted public https redirect and serves the image", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { location: "https://shop.cdn.shopify.com/files/real.png" } }),
      )
      .mockResolvedValueOnce(imageResponse());
    vi.stubGlobal("fetch", fetchMock);
    const res = await GET(request("https://cdn.shopify.com/files/redirected.png"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("refuses a redirect that leaves public https (link-local metadata), without a second hop", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const res = await GET(request("https://cdn.shopify.com/files/redirect-to-metadata.png"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("image/svg+xml");
    expect(res.headers.get("x-reea-image")).toBe("miss");
    // Retries repeat the ORIGINAL hop; the private target is never dialled.
    const called = fetchMock.mock.calls.map((call) => String((call as unknown[])[0]));
    expect(called.every((url) => url === "https://cdn.shopify.com/files/redirect-to-metadata.png")).toBe(true);
  });

  it("refuses a redirect to a host outside the store allowlist, without dialling it", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(null, { status: 302, headers: { location: "https://cdn2.shopify.com/files/real.png" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const res = await GET(request("https://cdn.shopify.com/files/redirect-away.png"));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-reea-image")).toBe("miss");
    const called = fetchMock.mock.calls.map((call) => String((call as unknown[])[0]));
    expect(called.every((url) => url === "https://cdn.shopify.com/files/redirect-away.png")).toBe(true);
  });

  it("refuses a redirect to an allowlisted host that resolves to a private address", async () => {
    dnsLookup.mockImplementation(async (hostname: string) =>
      String(hostname).startsWith("private.") ? PRIVATE : PUBLIC,
    );
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(null, {
          status: 302,
          headers: { location: "https://private.shopifycdn.com/files/hidden.png" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const res = await GET(request("https://cdn.shopify.com/files/redirect-private.png"));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-reea-image")).toBe("miss");
    // The private target is never dialled; only the original hop is fetched.
    const called = fetchMock.mock.calls.map((call) => String((call as unknown[])[0]));
    expect(called.every((url) => url === "https://cdn.shopify.com/files/redirect-private.png")).toBe(true);
  });

  it("stops reading a body that exceeds the cap instead of buffering it whole", async () => {
    const tooBig = new Uint8Array(6 * 1024 * 1024 + 1);
    const fetchMock = vi.fn(async () => imageResponse(tooBig));
    vi.stubGlobal("fetch", fetchMock);
    const res = await GET(request("https://cdn.shopify.com/files/huge.png"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("image/svg+xml");
    expect(res.headers.get("x-reea-image")).toBe("miss");
  });
});
