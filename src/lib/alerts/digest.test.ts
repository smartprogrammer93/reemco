import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { isoWeekMonday, sendWeeklyDigest } from "@/lib/alerts/digest";
import type { Mailer, OutboundEmail } from "@/lib/alerts/mailer";
import { confirmAlert, subscribeToAlert } from "@/lib/alerts/subscriptions";
import { createTestCatalog, daysBefore, rawItem, store, type TestCatalog } from "@/lib/catalog/test-catalog";
import type { ProductIdentity } from "@/lib/retailers/types";

/**
 * The digest acceptance test for plan §5.4: it renders in EN and AR, lists only
 * validated drops, and goes out once per week per confirmed subscriber.
 */

const SECRET = "test-alert-secret-0123456789";
const ORIGIN = "https://reemco.test";
const NOW = new Date("2026-12-20T12:00:00Z");

class RecordingMailer implements Mailer {
  sent: OutboundEmail[] = [];
  async send(message: OutboundEmail): Promise<void> {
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

const PHONE: ProductIdentity[] = [{ kind: "mpn", value: "PHONE-A", scope: "global" }];
const LAPTOP: ProductIdentity[] = [{ kind: "mpn", value: "LAPTOP-B", scope: "global" }];
const CLAIM_ONLY: ProductIdentity[] = [{ kind: "mpn", value: "PHONE-C", scope: "global" }];

async function subscribe(email: string, locale: "en" | "ar", productId: string, confirm = true) {
  const outcome = await subscribeToAlert(catalog.db, {
    product: productId,
    email,
    kind: "any_drop",
    locale,
    now: NOW,
    origin: ORIGIN,
    secret: SECRET,
    mailer,
  });
  expect(outcome.ok).toBe(true);
  if (!confirm) return;
  const confirmMail = mailer.sent[mailer.sent.length - 1];
  const marker = "confirm?token=";
  const token = confirmMail.text.slice(confirmMail.text.indexOf(marker) + marker.length).split(/[\s&]/)[0];
  const confirmed = await confirmAlert(catalog.db, token, { now: NOW, secret: SECRET, origin: ORIGIN });
  expect(confirmed.status).toBe("confirmed");
}

async function seedWeek(): Promise<string> {
  // A: an observed 20 % drop, with the source's Arabic title.
  const phone = await store(
    catalog,
    catalog.blinkId,
    rawItem({
      identities: PHONE,
      title: "Honor Magic 9",
      titleAr: "هونر ماجيك 9",
      priceKwd: "349.000",
      fetchedAt: daysBefore(NOW, 9),
    }),
  );
  await store(
    catalog,
    catalog.blinkId,
    rawItem({
      identities: PHONE,
      title: "Honor Magic 9",
      titleAr: "هونر ماجيك 9",
      priceKwd: "279.000",
      fetchedAt: daysBefore(NOW, 2),
    }),
  );
  // B: another observed drop at a second store.
  await store(
    catalog,
    catalog.quadraId,
    rawItem({
      externalId: "quadra-dell",
      sourceUrl: "https://quadrastores.com/products/dell-inspiron",
      identities: LAPTOP,
      title: "Dell Inspiron 15",
      categorySlug: "laptops",
      priceKwd: "199.000",
      fetchedAt: daysBefore(NOW, 8),
    }),
  );
  await store(
    catalog,
    catalog.quadraId,
    rawItem({
      externalId: "quadra-dell",
      sourceUrl: "https://quadrastores.com/products/dell-inspiron",
      identities: LAPTOP,
      title: "Dell Inspiron 15",
      categorySlug: "laptops",
      priceKwd: "179.000",
      fetchedAt: daysBefore(NOW, 1),
    }),
  );
  // C: a retailer strikethrough we never observed — never a digest row.
  await store(
    catalog,
    catalog.blinkId,
    rawItem({
      externalId: "samsung-a56",
      sourceUrl: "https://blink.com.kw/products/samsung-a56",
      identities: CLAIM_ONLY,
      title: "Samsung Galaxy A56",
      priceKwd: "129.000",
      wasPriceKwd: "159.000",
      fetchedAt: daysBefore(NOW, 1),
    }),
  );
  return phone.productId;
}

describe("weekly deal digest", () => {
  it("renders in EN and AR, lists only validated drops, and sends once per week", async () => {
    const phoneId = await seedWeek();
    await subscribe("en-shopper@example.com", "en", phoneId);
    await subscribe("ar-shopper@example.com", "ar", phoneId);
    await subscribe("pending@example.com", "en", phoneId, false);

    expect(isoWeekMonday(NOW)).toBe("2026-12-14");

    const result = await sendWeeklyDigest(catalog.db, {
      now: NOW,
      mailer,
      secret: SECRET,
      origin: ORIGIN,
    });
    expect(result.skipped).toBe(false);
    expect(result.weekStart).toBe("2026-12-14");
    expect(result.drops).toBe(2);
    expect(result.recipients).toBe(2);
    expect(result.sent).toBe(2);
    expect(result.failed).toBe(0);

    const digestMails = mailer.sent.filter((mail) => mail.subject.includes("digest") || mail.subject.includes("ملخص"));
    expect(digestMails).toHaveLength(2);
    const en = digestMails.find((mail) => mail.to === "en-shopper@example.com");
    const ar = digestMails.find((mail) => mail.to === "ar-shopper@example.com");
    expect(en).toBeDefined();
    expect(ar).toBeDefined();
    if (!en || !ar) return;

    // EN: English copy, both validated drops, the watched product called out.
    expect(en.subject).toBe("Reemco weekly deal digest: 2 validated price drops");
    expect(en.text).toContain("Weekly deal digest");
    expect(en.text).toContain("Honor Magic 9");
    expect(en.text).toContain("was KD 349.000");
    expect(en.text).toContain("now KD 279.000");
    expect(en.text).toContain("20% lower");
    expect(en.text).toContain("Store: Blink");
    expect(en.text).toContain("Dell Inspiron 15");
    expect(en.text).toContain("Store: Quadra");
    expect(en.text).toContain("You are watching Honor Magic 9: it dropped 20%.");
    expect(en.text).toContain(`${ORIGIN}/product/`);
    expect(en.text).toContain(`${ORIGIN}/api/alerts/unsubscribe?token=`);
    // The strikethrough-only product is absent: we never observed its drop.
    expect(en.text).not.toContain("Samsung Galaxy A56");

    // AR: Arabic copy and layout, the source's Arabic title, same observations.
    expect(ar.subject).toBe("ملخص عروض ريمكو الأسبوعي: 2 انخفاض سعر موثّق");
    expect(ar.text).toContain("ملخص العروض الأسبوعي");
    expect(ar.text).toContain("هونر ماجيك 9");
    expect(ar.text).toContain("كان 349.000 د.ك");
    expect(ar.text).toContain("الآن 279.000 د.ك");
    expect(ar.text).toContain("أقل بنسبة 20%");
    expect(ar.text).toContain("المتجر: Blink");
    expect(ar.text).toContain("تتابع هونر ماجيك 9: انخفض بنسبة 20%.");
    expect(ar.html).toContain('dir="rtl"');
    expect(ar.html).toContain('lang="ar"');
    expect(ar.text).not.toContain("Samsung Galaxy A56");

    // A pending address is not a digest recipient.
    expect(mailer.sent.some((mail) => mail.to === "pending@example.com" && mail.subject.includes("digest"))).toBe(false);

    // Re-running inside the same ISO week is a no-op.
    const again = await sendWeeklyDigest(catalog.db, {
      now: new Date(NOW.getTime() + 60 * 60 * 1000),
      mailer,
      secret: SECRET,
      origin: ORIGIN,
    });
    expect(again.sent).toBe(0);
    expect(again.drops).toBe(2);
  });

  it("sends nothing when the week has no validated drops", async () => {
    const empty = await createTestCatalog();
    try {
      const result = await sendWeeklyDigest(empty.db, {
        now: NOW,
        mailer,
        secret: SECRET,
        origin: ORIGIN,
      });
      expect(result.skipped).toBe(false);
      expect(result.drops).toBe(0);
      expect(result.sent).toBe(0);
      expect(mailer.sent).toHaveLength(0);
    } finally {
      await empty.db.close();
    }
  });

  it("skips the digest when SMTP or the signing secret is missing", async () => {
    const noMailer = await sendWeeklyDigest(catalog.db, {
      now: NOW,
      mailer: null,
      secret: SECRET,
      origin: ORIGIN,
    });
    expect(noMailer.skipped).toBe(true);
    expect(noMailer.reason).toBe("mailer");
    const noSecret = await sendWeeklyDigest(catalog.db, {
      now: NOW,
      mailer,
      secret: null,
      origin: ORIGIN,
    });
    expect(noSecret.reason).toBe("secret");
  });
});
