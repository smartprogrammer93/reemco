import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { appendEvents } = vi.hoisted(() => ({ appendEvents: vi.fn(async () => []) }));
vi.mock("@/lib/event-store", () => ({ appendEvents }));

import { GET } from "@/app/go/[token]/route";
import { goHrefForOffer } from "@/lib/go";

const TOKEN = goHrefForOffer("Xcite", "https://www.xcite.com/airpods-pro-2/p")!.slice("/go/".length);
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

function call(token: string, headers: Record<string, string> = {}): Promise<Response> {
  const req = new NextRequest(`https://reemco.example/go/${token}`, {
    headers: { "user-agent": BROWSER_UA, ...headers },
  });
  return GET(req, { params: Promise.resolve({ token }) });
}

beforeEach(() => {
  appendEvents.mockClear();
});

describe("/go/<offer> click-out (Recovery Plan §5.4)", () => {
  it("302s a known offer to the retailer and logs one anonymous click", async () => {
    const res = await call(TOKEN);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://www.xcite.com/airpods-pro-2/p");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(appendEvents).toHaveBeenCalledTimes(1);
    expect(appendEvents).toHaveBeenCalledWith([{ type: "offer_click", retailer: "Xcite" }]);
  });

  it("does not log a bot or an explicit synthetic probe, but still redirects", async () => {
    const bot = await call(TOKEN, { "user-agent": "curl/8.5.0" });
    expect(bot.status).toBe(302);
    expect(appendEvents).not.toHaveBeenCalled();

    // REEA-1920 — a review probe names its role and must not inflate clicks.
    const review = await call(TOKEN, { "user-agent": "Reemco-Review/1.0" });
    expect(review.status).toBe(302);
    expect(appendEvents).not.toHaveBeenCalled();

    const probe = await call(TOKEN, { "x-reemco-probe": "1" });
    expect(probe.status).toBe(302);
    expect(appendEvents).not.toHaveBeenCalled();

    // `probe=human` is a real person and counts.
    const human = await call(TOKEN, { "x-reemco-probe": "human" });
    expect(human.status).toBe(302);
    expect(appendEvents).toHaveBeenCalledTimes(1);
  });

  it("redirects home for an invalid token instead of dead-ending the click", async () => {
    const res = await call("not-a-token");
    expect(res.status).toBe(302);
    // A RELATIVE Location: the shopper stays on the host they used. Behind
    // Caddy the app sees an internal URL, so building the redirect from
    // `req.url` sent them to https://0.0.0.0:3000/ on production.
    expect(res.headers.get("location")).toBe("/");
    expect(appendEvents).not.toHaveBeenCalled();
  });

  it("keeps an invalid token's redirect on the shopper's host, not the bind address", async () => {
    const req = new NextRequest("http://0.0.0.0:3000/go/broken-token", {
      headers: { "user-agent": BROWSER_UA, host: "ns539626.ip-144-217-72.net" },
    });
    const res = await GET(req, { params: Promise.resolve({ token: "broken-token" }) });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/");
    expect(res.headers.get("location")).not.toContain("0.0.0.0");
  });
});
