import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { dispatchPriceAlerts } from "@/lib/alerts/dispatch";
import type { Mailer, OutboundEmail } from "@/lib/alerts/mailer";
import { confirmAlert, subscribeToAlert, subscriptionState, unsubscribeAlert } from "@/lib/alerts/subscriptions";
import { alertAddressKey } from "@/lib/alerts/rate-limit";
import { signAlertToken } from "@/lib/alerts/tokens";
import { createTestCatalog, daysBefore, rawItem, store, type TestCatalog } from "@/lib/catalog/test-catalog";

/**
 * The acceptance test for plan §5.4: an alert fires on a real price change we
 * observed, and it stays quiet for everything that is not one.
 */

const SECRET = "test-alert-secret-0123456789";
const ORIGIN = "https://reemco.test";
const NOW = new Date("2026-12-20T12:00:00Z");
const EMAIL = "shopper@example.com";

class RecordingMailer implements Mailer {
  sent: OutboundEmail[] = [];
  fail = false;
  async send(message: OutboundEmail): Promise<void> {
    if (this.fail) throw new Error("smtp is down");
    this.sent.push(message);
  }
}

let catalog: TestCatalog;
let mailer: RecordingMailer;

beforeEach(async () => {
  catalog = await createTestCatalog();
  mailer = new RecordingMailer();
});

afterAll(async () => {
  await catalog?.db.close();
});

async function setWatermark(at: Date): Promise<void> {
  await catalog.db.query(
    "update alert_dispatch_state set last_dispatch_at = $1 where key = 'price_drops'",
    [at.toISOString()],
  );
}

function tokenFrom(text: string, kind: "confirm" | "unsubscribe"): string {
  const marker = `${kind}?token=`;
  const at = text.indexOf(marker);
  if (at < 0) throw new Error(`no ${kind} link in: ${text}`);
  return text.slice(at + marker.length).split(/[\s&]/)[0];
}

async function subscribeAndConfirm(input: {
  product: string;
  kind: "any_drop" | "target_price";
  targetPriceKwd?: string;
  locale?: "en" | "ar";
  email?: string;
  confirm?: boolean;
  now?: Date;
}) {
  const outcome = await subscribeToAlert(catalog.db, {
    product: input.product,
    email: input.email ?? EMAIL,
    kind: input.kind,
    targetPriceKwd: input.targetPriceKwd,
    locale: input.locale ?? "en",
    now: input.now ?? NOW,
    origin: ORIGIN,
    secret: SECRET,
    mailer,
  });
  expect(outcome.ok).toBe(true);
  if (!outcome.ok) throw new Error("subscribe failed");
  if (input.confirm === false) return outcome;
  const confirmMail = mailer.sent[mailer.sent.length - 1];
  const token = tokenFrom(confirmMail.text, "confirm");
  const confirmed = await confirmAlert(catalog.db, token, {
    now: input.now ?? NOW,
    secret: SECRET,
    origin: ORIGIN,
  });
  expect(confirmed.status).toBe("confirmed");
  return outcome;
}

async function storeAt(productId: string | undefined, priceKwd: string, fetchedAt: Date, overrides = {}) {
  const outcome = await store(
    catalog,
    catalog.blinkId,
    rawItem({ priceKwd, fetchedAt, ...overrides }),
  );
  if (productId) expect(outcome.productId).toBe(productId);
  return outcome;
}

describe("price-drop alerts", () => {
  it("fires on a real price change we observed, once", async () => {
    const first = await storeAt(undefined, "349.000", daysBefore(NOW, 3));
    await subscribeAndConfirm({ product: first.productId, kind: "any_drop" });
    expect(mailer.sent).toHaveLength(1); // the confirmation email
    expect(mailer.sent[0].text).toContain("Confirm this alert");

    await storeAt(first.productId, "279.000", new Date(NOW.getTime() - 60 * 60 * 1000));
    await setWatermark(daysBefore(NOW, 1));

    const result = await dispatchPriceAlerts(catalog.db, {
      now: NOW,
      mailer,
      secret: SECRET,
      origin: ORIGIN,
    });
    expect(result.skipped).toBe(false);
    expect(result.sent).toBe(1);
    expect(result.failed).toBe(0);

    const alert = mailer.sent[1];
    expect(alert.to).toBe(EMAIL);
    expect(alert.subject).toContain("279.000");
    expect(alert.text).toContain("Honor Magic 9 Pro Max 5G Gaming Mobile, 512 GB");
    expect(alert.text).toContain("was KD 349.000");
    expect(alert.text).toContain("now KD 279.000");
    expect(alert.text).toContain("20% lower");
    expect(alert.text).toContain("Store: Blink");
    expect(alert.text).toContain(`${ORIGIN}/product/`);
    expect(alert.text).toContain(`${ORIGIN}/api/alerts/unsubscribe?token=`);

    // The observation is the offer's current price and the delivery is unique.
    const { rows } = await catalog.db.query<{ status: string }>(
      "select status from alert_deliveries where kind = 'price_drop'",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("sent");

    const again = await dispatchPriceAlerts(catalog.db, {
      now: new Date(NOW.getTime() + 60 * 1000),
      mailer,
      secret: SECRET,
      origin: ORIGIN,
    });
    expect(again.sent).toBe(0);
    expect(mailer.sent).toHaveLength(2);
  });

  it("respects a target price: fires below it, stays quiet above it", async () => {
    const first = await storeAt(undefined, "349.000", daysBefore(NOW, 3));
    await subscribeAndConfirm({
      product: first.productId,
      kind: "target_price",
      targetPriceKwd: "300.000",
    });

    // A real drop that is still above the target is not the alert they asked for.
    await storeAt(first.productId, "320.000", new Date(NOW.getTime() - 2 * 60 * 60 * 1000));
    await setWatermark(daysBefore(NOW, 4));
    const aboveTarget = await dispatchPriceAlerts(catalog.db, {
      now: NOW,
      mailer,
      secret: SECRET,
      origin: ORIGIN,
    });
    expect(aboveTarget.scanned).toBe(1);
    expect(aboveTarget.sent).toBe(0);

    await storeAt(first.productId, "279.000", new Date(NOW.getTime() + 60 * 60 * 1000));
    const below = await dispatchPriceAlerts(catalog.db, {
      now: new Date(NOW.getTime() + 2 * 60 * 60 * 1000),
      mailer,
      secret: SECRET,
      origin: ORIGIN,
    });
    expect(below.sent).toBe(1);
    expect(mailer.sent[1].text).toContain("now KD 279.000");
  });

  it("does not fire on a price rise", async () => {
    const first = await storeAt(undefined, "349.000", daysBefore(NOW, 3));
    await subscribeAndConfirm({ product: first.productId, kind: "any_drop" });
    await storeAt(first.productId, "399.000", new Date(NOW.getTime() - 60 * 60 * 1000));
    await setWatermark(daysBefore(NOW, 1));
    const result = await dispatchPriceAlerts(catalog.db, {
      now: NOW,
      mailer,
      secret: SECRET,
      origin: ORIGIN,
    });
    expect(result.scanned).toBe(0);
    expect(result.sent).toBe(0);
  });

  it("ignores a retailer strikethrough we never observed", async () => {
    const first = await storeAt(undefined, "349.000", daysBefore(NOW, 2), { wasPriceKwd: "499.000" });
    await subscribeAndConfirm({ product: first.productId, kind: "any_drop" });
    await storeAt(first.productId, "349.000", new Date(NOW.getTime() - 60 * 60 * 1000), {
      wasPriceKwd: "499.000",
    });
    await setWatermark(daysBefore(NOW, 1));
    const result = await dispatchPriceAlerts(catalog.db, {
      now: NOW,
      mailer,
      secret: SECRET,
      origin: ORIGIN,
    });
    expect(result.sent).toBe(0);
  });

  it("never emails an unconfirmed or unsubscribed address", async () => {
    const first = await storeAt(undefined, "349.000", daysBefore(NOW, 3));
    await subscribeAndConfirm({ product: first.productId, kind: "any_drop", confirm: false });
    await storeAt(first.productId, "279.000", new Date(NOW.getTime() - 60 * 60 * 1000));
    await setWatermark(daysBefore(NOW, 1));
    expect(
      (await dispatchPriceAlerts(catalog.db, { now: NOW, mailer, secret: SECRET, origin: ORIGIN }))
        .sent,
    ).toBe(0);

    // Confirm, then unsubscribe from the emailed link.
    const confirmToken = tokenFrom(mailer.sent[0].text, "confirm");
    await confirmAlert(catalog.db, confirmToken, { now: NOW, secret: SECRET, origin: ORIGIN });
    const unsubscribeToken = signAlertToken(
      (await catalog.db.query<{ id: string }>("select id from alert_subscriptions")).rows[0].id,
      "unsubscribe",
      SECRET,
    );
    const unsubscribed = await unsubscribeAlert(catalog.db, unsubscribeToken, {
      now: NOW,
      secret: SECRET,
      origin: ORIGIN,
    });
    expect(unsubscribed.status).toBe("unsubscribed");
    expect(
      (await dispatchPriceAlerts(catalog.db, { now: NOW, mailer, secret: SECRET, origin: ORIGIN }))
        .sent,
    ).toBe(0);
  });

  it("keeps an unsubscribe until the person clicks a fresh confirm link", async () => {
    const first = await storeAt(undefined, "349.000", daysBefore(NOW, 3));
    await subscribeAndConfirm({ product: first.productId, kind: "any_drop" });
    const { rows } = await catalog.db.query<{ id: string }>("select id from alert_subscriptions");
    const unsubscribed = await unsubscribeAlert(
      catalog.db,
      signAlertToken(rows[0].id, "unsubscribe", SECRET),
      { now: NOW, secret: SECRET, origin: ORIGIN },
    );
    expect(unsubscribed.status).toBe("unsubscribed");

    // A bare re-subscribe edits the row and sends a fresh confirm link, but it
    // does not turn the unsubscribe off by itself.
    const again = await subscribeToAlert(catalog.db, {
      product: first.productId,
      email: EMAIL,
      kind: "any_drop",
      now: NOW,
      origin: ORIGIN,
      secret: SECRET,
      mailer,
    });
    expect(again.ok).toBe(true);
    if (!again.ok) throw new Error("resubscribe failed");
    expect(again.status).toBe("unsubscribed");
    expect(again.confirmEmailSent).toBe(true);
    expect((await subscriptionState(catalog.db, { product: first.productId, email: EMAIL }))?.status).toBe(
      "unsubscribed",
    );

    // Clicking the fresh confirm link is the explicit opt-in.
    const confirmMail = mailer.sent[mailer.sent.length - 1];
    const confirmed = await confirmAlert(catalog.db, tokenFrom(confirmMail.text, "confirm"), {
      now: NOW,
      secret: SECRET,
      origin: ORIGIN,
    });
    expect(confirmed.status).toBe("confirmed");
    expect((await subscriptionState(catalog.db, { product: first.productId, email: EMAIL }))?.status).toBe(
      "confirmed",
    );
  });

  it("does not confirm an expired link, and skips a tampered one", async () => {
    const first = await storeAt(undefined, "349.000", daysBefore(NOW, 3));
    const past = new Date(NOW.getTime() - 10 * 24 * 60 * 60 * 1000);
    await subscribeAndConfirm({ product: first.productId, kind: "any_drop", confirm: false, now: past });
    const token = tokenFrom(mailer.sent[0].text, "confirm");

    const expired = await confirmAlert(catalog.db, token, { now: NOW, secret: SECRET, origin: ORIGIN });
    expect(expired.status).toBe("expired");

    // Flip the signature's first character. Replacing the last two with "xx"
    // is a no-op when the MAC already ends in "xx", and the last base64url
    // character carries padding bits a change may not alter, so the token
    // could stay valid and answer "expired" instead of "invalid".
    const [version, idPart, signature] = token.split(".");
    const tamperedToken = `${version}.${idPart}.${signature[0] === "A" ? "B" : "A"}${signature.slice(1)}`;
    const tampered = await confirmAlert(catalog.db, tamperedToken, {
      now: NOW,
      secret: SECRET,
      origin: ORIGIN,
    });
    expect(tampered.status).toBe("invalid");

    // A confirm token is not an unsubscribe token.
    const wrongPurpose = await unsubscribeAlert(catalog.db, token, {
      now: NOW,
      secret: SECRET,
      origin: ORIGIN,
    });
    expect(wrongPurpose.status).toBe("invalid");
  });

  it("skips the sweep when SMTP or the signing secret is missing", async () => {
    const noMailer = await dispatchPriceAlerts(catalog.db, {
      now: NOW,
      mailer: null,
      secret: SECRET,
      origin: ORIGIN,
    });
    expect(noMailer.skipped).toBe(true);
    expect(noMailer.reason).toBe("mailer");
    const noSecret = await dispatchPriceAlerts(catalog.db, {
      now: NOW,
      mailer,
      secret: null,
      origin: ORIGIN,
    });
    expect(noSecret.reason).toBe("secret");
  });

  it("records a failed send instead of retrying it", async () => {
    const first = await storeAt(undefined, "349.000", daysBefore(NOW, 3));
    await subscribeAndConfirm({ product: first.productId, kind: "any_drop" });
    await storeAt(first.productId, "279.000", new Date(NOW.getTime() - 60 * 60 * 1000));
    await setWatermark(daysBefore(NOW, 1));
    mailer.fail = true;
    const result = await dispatchPriceAlerts(catalog.db, {
      now: NOW,
      mailer,
      secret: SECRET,
      origin: ORIGIN,
    });
    expect(result.sent).toBe(0);
    expect(result.failed).toBe(1);
    const { rows } = await catalog.db.query<{ status: string }>(
      "select status from alert_deliveries where kind = 'price_drop'",
    );
    expect(rows[0].status).toBe("failed");
  });
});

describe("alert change authorisation", () => {
  it("a bare POST cannot rewrite a confirmed alert; the signed link applies the change", async () => {
    const first = await storeAt(undefined, "349.000", daysBefore(NOW, 3));
    await subscribeAndConfirm({ product: first.productId, kind: "any_drop" });
    expect(
      (await subscriptionState(catalog.db, { product: first.productId, email: EMAIL }))?.kind,
    ).toBe("any_drop");
    mailer.sent.length = 0;

    const changed = await subscribeToAlert(catalog.db, {
      product: first.productId,
      email: EMAIL,
      kind: "target_price",
      targetPriceKwd: "300.000",
      now: NOW,
      origin: ORIGIN,
      secret: SECRET,
      mailer,
    });
    expect(changed.ok).toBe(true);
    if (!changed.ok) throw new Error("edit failed");
    // The live alert is untouched until the signed link is clicked. This is
    // the line that fails on the pre-REEA-1920 code, where the POST rewrote
    // the confirmed row's kind and target from the address alone.
    const still = await subscriptionState(catalog.db, { product: first.productId, email: EMAIL });
    expect(still?.kind).toBe("any_drop");
    expect(still?.targetPriceKwd).toBeNull();
    expect(still?.changePending).toBe(true);
    expect(changed.status).toBe("confirmed");
    expect(changed.changePending).toBe(true);
    expect(changed.confirmEmailSent).toBe(true);
    expect(mailer.sent).toHaveLength(1);

    const confirmed = await confirmAlert(
      catalog.db,
      tokenFrom(mailer.sent[0].text, "confirm"),
      { now: NOW, secret: SECRET, origin: ORIGIN },
    );
    expect(confirmed.status).toBe("confirmed");
    const after = await subscriptionState(catalog.db, { product: first.productId, email: EMAIL });
    expect(after?.kind).toBe("target_price");
    expect(after?.targetPriceKwd).toBe("300.000");
    expect(after?.changePending).toBe(false);
  });

  it("an unchanged confirmed alert sends no mail and stages nothing", async () => {
    const first = await storeAt(undefined, "349.000", daysBefore(NOW, 3));
    await subscribeAndConfirm({ product: first.productId, kind: "any_drop" });
    mailer.sent.length = 0;

    const again = await subscribeToAlert(catalog.db, {
      product: first.productId,
      email: EMAIL,
      kind: "any_drop",
      now: NOW,
      origin: ORIGIN,
      secret: SECRET,
      mailer,
    });
    expect(again.ok).toBe(true);
    if (!again.ok) throw new Error("repeat failed");
    expect(again.status).toBe("confirmed");
    expect(again.changePending).toBe(false);
    expect(again.confirmEmailSent).toBe(false);
    expect(mailer.sent).toHaveLength(0);
  });

  it("an unsubscribed row re-subscribes only through the signed link, with the staged change", async () => {
    const first = await storeAt(undefined, "349.000", daysBefore(NOW, 3));
    await subscribeAndConfirm({ product: first.productId, kind: "any_drop" });
    const { rows } = await catalog.db.query<{ id: string }>("select id from alert_subscriptions");
    await unsubscribeAlert(catalog.db, signAlertToken(rows[0].id, "unsubscribe", SECRET), {
      now: NOW,
      secret: SECRET,
      origin: ORIGIN,
    });
    mailer.sent.length = 0;

    const resub = await subscribeToAlert(catalog.db, {
      product: first.productId,
      email: EMAIL,
      kind: "target_price",
      targetPriceKwd: "250.000",
      now: NOW,
      origin: ORIGIN,
      secret: SECRET,
      mailer,
    });
    expect(resub.ok).toBe(true);
    if (!resub.ok) throw new Error("resubscribe failed");
    expect(resub.status).toBe("unsubscribed");
    expect(resub.changePending).toBe(true);
    expect(mailer.sent).toHaveLength(1);
    expect(
      (await subscriptionState(catalog.db, { product: first.productId, email: EMAIL }))?.status,
    ).toBe("unsubscribed");

    await confirmAlert(catalog.db, tokenFrom(mailer.sent[0].text, "confirm"), {
      now: NOW,
      secret: SECRET,
      origin: ORIGIN,
    });
    const after = await subscriptionState(catalog.db, { product: first.productId, email: EMAIL });
    expect(after?.status).toBe("confirmed");
    expect(after?.kind).toBe("target_price");
    expect(after?.targetPriceKwd).toBe("250.000");
  });

  it("a pending alert accepts a bare edit and confirms with the latest values", async () => {
    const first = await storeAt(undefined, "349.000", daysBefore(NOW, 3));
    await subscribeAndConfirm({ product: first.productId, kind: "any_drop", confirm: false });
    mailer.sent.length = 0;

    const edit = await subscribeToAlert(catalog.db, {
      product: first.productId,
      email: EMAIL,
      kind: "target_price",
      targetPriceKwd: "200.000",
      now: NOW,
      origin: ORIGIN,
      secret: SECRET,
      mailer,
    });
    expect(edit.ok).toBe(true);
    if (!edit.ok) throw new Error("pending edit failed");
    expect(edit.status).toBe("pending");
    expect(edit.changePending).toBe(false);
    expect(mailer.sent).toHaveLength(1);

    await confirmAlert(catalog.db, tokenFrom(mailer.sent[0].text, "confirm"), {
      now: NOW,
      secret: SECRET,
      origin: ORIGIN,
    });
    const state = await subscriptionState(catalog.db, { product: first.productId, email: EMAIL });
    expect(state?.status).toBe("confirmed");
    expect(state?.kind).toBe("target_price");
    expect(state?.targetPriceKwd).toBe("200.000");
  });

  it("a staged change survives a denied confirmation-email budget", async () => {
    const first = await storeAt(undefined, "349.000", daysBefore(NOW, 3));
    await subscribeAndConfirm({ product: first.productId, kind: "any_drop" });
    // The confirm link from the first email is still a valid capability.
    const earlierToken = tokenFrom(mailer.sent[0].text, "confirm");
    mailer.sent.length = 0;

    const changed = await subscribeToAlert(catalog.db, {
      product: first.productId,
      email: EMAIL,
      kind: "target_price",
      targetPriceKwd: "300.000",
      now: NOW,
      origin: ORIGIN,
      secret: SECRET,
      mailer,
      sendGate: async () => false,
    });
    expect(changed.ok).toBe(true);
    if (!changed.ok) throw new Error("budgeted edit failed");
    expect(changed.changePending).toBe(true);
    expect(changed.confirmEmailSent).toBe(false);
    expect(mailer.sent).toHaveLength(0);

    // The staged values live on the row, so any signed link applies them.
    await confirmAlert(catalog.db, earlierToken, { now: NOW, secret: SECRET, origin: ORIGIN });
    const after = await subscriptionState(catalog.db, { product: first.productId, email: EMAIL });
    expect(after?.kind).toBe("target_price");
    expect(after?.targetPriceKwd).toBe("300.000");
  });

  it("budgets one inbox, not its +tag or Gmail-dotted variants", () => {
    expect(alertAddressKey("shopper@example.com")).toBe(
      alertAddressKey("shopper+deals@example.com"),
    );
    expect(alertAddressKey("shopper@gmail.com")).toBe(
      alertAddressKey("s.h.o.p.p.e.r+deals@gmail.com"),
    );
    // Other providers may treat dots as distinct addresses.
    expect(alertAddressKey("a.b@yahoo.com")).not.toBe(alertAddressKey("ab@yahoo.com"));
  });
});
