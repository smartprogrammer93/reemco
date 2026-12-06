import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestCatalog, daysBefore, rawItem, store, type TestCatalog } from "@/lib/catalog/test-catalog";
import type { OutboundEmail } from "@/lib/alerts/mailer";

/**
 * The HTTP surface of the alerts backend (plan §5.4): subscribe, confirm from
 * the emailed link, unsubscribe, and the state the product page reads.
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

function post(body: unknown): Promise<Response> {
  return subscribe(
    new Request("https://reemco.test/api/alerts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

function tokenFrom(text: string): string {
  const marker = "confirm?token=";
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
    const body = (await created.json()) as { ok: boolean; status: string; confirmEmailSent: boolean };
    expect(body).toEqual({ ok: true, status: "pending", confirmEmailSent: true });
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

    // Subscribing again edits the alert and does not email a second confirm.
    const edited = await post({
      product: productSlug,
      email: "shopper@example.com",
      kind: "any_drop",
      locale: "en",
    });
    expect((await edited.json()) as { status: string }).toMatchObject({ status: "confirmed", confirmEmailSent: false });
    expect(sent).toHaveLength(1);

    const unsubRes = await unsubscribe(
      new Request(
        `https://reemco.test/api/alerts/unsubscribe?token=${encodeURIComponent(
          sent[0].text.slice(sent[0].text.indexOf("unsubscribe?token=") + "unsubscribe?token=".length).split(/[\s&]/)[0],
        )}`,
      ),
    );
    expect(unsubRes.status).toBe(200);
    expect(await unsubRes.text()).toContain("You are unsubscribed");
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
});
