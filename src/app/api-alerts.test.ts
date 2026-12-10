import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestCatalog, daysBefore, rawItem, store, type TestCatalog } from "@/lib/catalog/test-catalog";
import type { OutboundEmail } from "@/lib/alerts/mailer";
import { resetRateLimiter } from "@/lib/rate-limit";

/**
 * The HTTP surface of the alerts backend (plan §5.4): subscribe, confirm from
 * the emailed link, unsubscribe, and the state the product page reads. Also
 * the abuse controls: a per-IP request budget, a per-address email budget, and
 * an unsubscribe that survives a bare re-subscribe.
 */

const sent: OutboundEmail[] = [];
const { dbRef } = vi.hoisted(() => ({ dbRef: { current: null as unknown } }));

vi.mock("@/lib/catalog/db", () => ({ catalogDb: () => dbRef.current }));
vi.mock("@/lib/alerts/mailer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/alerts/mailer")>();
  return {
    ...actual,
    smtpMailer: () => ({ send: async (message: OutboundEmail) => void sent.push(message) }),
  };
});

import { GET as getState, POST as subscribe } from "@/app/api/alerts/route";
import { GET as confirm } from "@/app/api/alerts/confirm/route";
import { GET as unsubscribe } from "@/app/api/alerts/unsubscribe/route";

const SECRET = "test-alert-secret-0123456789";
const NOW = new Date("2026-12-20T12:00:00Z");

let catalog: TestCatalog;
let productSlug: string;

beforeEach(async () => {
  // The shared limiter degrades to the per-process window in tests; start each
  // case with empty buckets and no KV binding.
  process.env.REDIS_URL = "";
  process.env.KV_REST_API_URL = "";
  process.env.KV_REST_API_TOKEN = "";
  resetRateLimiter();
  sent.length = 0;
  process.env.DATABASE_URL = "postgres://test/test";
  process.env.REEMCO_ALERT_TOKEN_SECRET = SECRET;
  catalog = await createTestCatalog();
  dbRef.current = catalog.db;
  const item = await store(catalog, catalog.blinkId, rawItem({ fetchedAt: daysBefore(NOW, 1) }));
  const { rows } = await catalog.db.query<{ slug: string }>("select slug from products where id = $1", [
    item.productId,
  ]);
  productSlug = rows[0].slug;
});

afterAll(async () => {
  await catalog?.db.close();
});

function post(body: unknown, ip = "203.0.113.9"): Promise<Response> {
  return subscribe(
    new Request("https://reemco.test/api/alerts", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify(body),
    }),
  );
}

function tokenFrom(text: string): string {
  const marker = "confirm?token=";
  return text.slice(text.indexOf(marker) + marker.length).split(/[\s&]/)[0];
}

function unsubscribeTokenFrom(text: string): string {
  const marker = "unsubscribe?token=";
  return text.slice(text.indexOf(marker) + marker.length).split(/[\s&]/)[0];
}

describe("/api/alerts", () => {
  it("subscribes, confirms from the emailed link, and unsubscribes", async () => {
    const created = await post({
      product: productSlug,
      email: "Shopper@Example.com",
      kind: "target_price",
      targetPriceKwd: "300.000",
      locale: "ar",
    });
    expect(created.status).toBe(200);
    const body = (await created.json()) as {
      ok: boolean;
      status: string;
      confirmEmailSent: boolean;
      changePending: boolean;
    };
    expect(body).toEqual({
      ok: true,
      status: "pending",
      confirmEmailSent: true,
      changePending: false,
    });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("shopper@example.com");
    expect(sent[0].subject).toBe("أكّد تنبيه السعر في ريمكو");

    const state = await getState(
      new Request(`https://reemco.test/api/alerts?product=${productSlug}&email=shopper@example.com`),
    );
    expect(state.status).toBe(200);
    expect(await state.json()).toEqual({
      ok: true,
      status: "pending",
      kind: "target_price",
      targetPriceKwd: "300.000",
      changePending: false,
    });

    const confirmRes = await confirm(
      new Request(`https://reemco.test/api/alerts/confirm?token=${encodeURIComponent(tokenFrom(sent[0].text))}`),
    );
    expect(confirmRes.status).toBe(200);
    expect(confirmRes.headers.get("content-type")).toContain("text/html");
    expect(await confirmRes.text()).toContain("تنبيه السعر مفعّل");

    const confirmed = await getState(
      new Request(`https://reemco.test/api/alerts?product=${productSlug}&email=shopper@example.com`),
    );
    expect((await confirmed.json()) as { status: string }).toMatchObject({ status: "confirmed" });

    // Subscribing again requests a change: the live alert keeps its values
    // until the person clicks the new signed link, which is emailed.
    const edited = await post({
      product: productSlug,
      email: "shopper@example.com",
      kind: "any_drop",
      locale: "en",
    });
    expect((await edited.json()) as { status: string }).toMatchObject({
      status: "confirmed",
      confirmEmailSent: true,
      changePending: true,
    });
    expect(sent).toHaveLength(2);
    const stillTarget = await getState(
      new Request(`https://reemco.test/api/alerts?product=${productSlug}&email=shopper@example.com`),
    );
    expect((await stillTarget.json()) as { kind: string; changePending: boolean }).toMatchObject({
      kind: "target_price",
      changePending: true,
    });

    const unsubRes = await unsubscribe(
      new Request(
        `https://reemco.test/api/alerts/unsubscribe?token=${encodeURIComponent(
          sent[0].text.slice(sent[0].text.indexOf("unsubscribe?token=") + "unsubscribe?token=".length).split(/[\s&]/)[0],
        )}`,
      ),
    );
    expect(unsubRes.status).toBe(200);
    // The row was created in Arabic and the staged locale change is not live
    // until its own link is clicked, so the unsubscribe page is Arabic here.
    expect(await unsubRes.text()).toMatch(/تم إلغاء الاشتراك|You are unsubscribed/);
  });

  it("rejects a bad address, a bad target, and an unknown product", async () => {
    const badEmail = await post({ product: productSlug, email: "not-an-email", kind: "any_drop" });
    expect(badEmail.status).toBe(400);
    expect((await badEmail.json()) as { code: string }).toMatchObject({ code: "invalid_email" });

    const badTarget = await post({ product: productSlug, email: "a@b.co", kind: "target_price" });
    expect(badTarget.status).toBe(400);
    expect((await badTarget.json()) as { code: string }).toMatchObject({ code: "invalid_target" });

    const unknown = await post({ product: "no-such-product", email: "a@b.co", kind: "any_drop" });
    expect(unknown.status).toBe(404);
    expect(sent).toHaveLength(0);
  });

  it("answers a tampered link with the invalid page, not a 500", async () => {
    const bad = await confirm(new Request("https://reemco.test/api/alerts/confirm?token=v1.nope.nope"));
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain("This link is not valid");
  });

  it("refuses the sixth sign-up in a minute with 429 and sends no sixth email", async () => {
    resetRateLimiter();
    for (let i = 0; i < 5; i += 1) {
      const res = await post(
        { product: productSlug, email: `shopper${i}@example.com`, kind: "any_drop" },
        "203.0.113.9",
      );
      expect(res.status).toBe(200);
    }
    const sixth = await post(
      { product: productSlug, email: "sixth@example.com", kind: "any_drop" },
      "203.0.113.9",
    );
    expect(sixth.status).toBe(429);
    expect(((await sixth.json()) as { ok: boolean }).ok).toBe(false);
    expect(sixth.headers.get("X-RateLimit-Remaining")).toBe("0");
    expect(Number(sixth.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    // The denied request never reached the mailer.
    expect(sent.filter((mail) => mail.to === "sixth@example.com")).toHaveLength(0);
  });

  it("caps confirmation emails to one address at five a day, from any caller", async () => {
    resetRateLimiter();
    const victim = "victim@example.com";
    for (let i = 0; i < 6; i += 1) {
      // A different IP each time, so only the address budget is exercised.
      const res = await post(
        { product: productSlug, email: victim, kind: "any_drop" },
        `198.51.100.${i + 1}`,
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { confirmEmailSent: boolean };
      expect(body.confirmEmailSent).toBe(i < 5);
    }
    expect(sent.filter((mail) => mail.to === victim)).toHaveLength(5);
  });

  it("keeps an unsubscribe until the person clicks a fresh confirm link", async () => {
    resetRateLimiter();
    const email = "unsub@example.com";
    const first = await post({ product: productSlug, email, kind: "any_drop" }, "203.0.113.9");
    expect(first.status).toBe(200);
    const confirmToken = tokenFrom(sent[0].text);
    expect((await confirm(new Request(
      `https://reemco.test/api/alerts/confirm?token=${encodeURIComponent(confirmToken)}`,
    ))).status).toBe(200);

    const unsubRes = await unsubscribe(
      new Request(
        `https://reemco.test/api/alerts/unsubscribe?token=${encodeURIComponent(
          unsubscribeTokenFrom(sent[0].text),
        )}`,
      ),
    );
    expect(unsubRes.status).toBe(200);

    // A bare re-subscribe from a different IP must NOT flip the row back to
    // pending: it sends a fresh confirm link and leaves the unsubscribe in place.
    const again = await post({ product: productSlug, email, kind: "any_drop" }, "198.51.100.7");
    expect(again.status).toBe(200);
    expect((await again.json()) as { status: string; confirmEmailSent: boolean }).toMatchObject({
      status: "unsubscribed",
      confirmEmailSent: true,
    });
    expect(sent).toHaveLength(2);
    const state = await getState(
      new Request(`https://reemco.test/api/alerts?product=${productSlug}&email=${email}`),
    );
    expect((await state.json()) as { status: string }).toMatchObject({ status: "unsubscribed" });

    // Clicking the fresh confirm link is the explicit opt-in.
    const reconfirm = await confirm(
      new Request(`https://reemco.test/api/alerts/confirm?token=${encodeURIComponent(tokenFrom(sent[1].text))}`),
    );
    expect(reconfirm.status).toBe(200);
    const after = await getState(
      new Request(`https://reemco.test/api/alerts?product=${productSlug}&email=${email}`),
    );
    expect((await after.json()) as { status: string }).toMatchObject({ status: "confirmed" });
  });
});
