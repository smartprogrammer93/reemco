/**
 * EN/AR copy for the price alerts and the weekly digest (plan §5.4).
 *
 * Static strings in both languages, like `i18n.ts`: nothing is machine
 * translated and no price is invented. Every number in an email comes from a
 * `price_history` observation; a product title in Arabic is the source's own
 * `title_ar` when the catalog has it, otherwise the English title is shown
 * as-is rather than guessed.
 *
 * The same builders produce the plain-text part and the HTML part, so the two
 * parts of one message can never disagree.
 */
import type { Locale } from "@/lib/i18n";

export interface AlertDropView {
  productTitle: string;
  productTitleAr: string | null;
  productSlug: string;
  retailerName: string;
  /** The offer's public page at the retailer — the source URL we recorded. */
  sourceUrl: string;
  currentPriceKwd: string;
  wasPriceKwd: string;
  dropPercent: number;
  /** When Reemco observed the lower price (ISO). */
  observedAt: string;
}

export interface AlertEmail {
  subject: string;
  text: string;
  html: string;
}

const en = {
  priceDropSubject: "Price drop: {product} is now KD {now}",
  confirmSubject: "Confirm your Reemco price alert",
  digestSubject: "Reemco weekly deal digest: {count} validated price drops",
  priceAlertTitle: "Price alert",
  digestTitle: "Weekly deal digest",
  confirmTitle: "One click to turn on this alert",
  confirmIntro: "Confirm this address and we will email you when the price of {product} changes.",
  confirmButton: "Confirm this alert",
  confirmExpiry: "This link works for 7 days.",
  wasLine: "was KD {was}",
  nowLine: "now KD {now}",
  dropLine: "{percent}% lower",
  observedLine: "We observed this price ourselves on {date}.",
  retailerLine: "Store: {retailer}",
  viewProduct: "See the price history",
  buyAt: "Open at {retailer}",
  digestIntro: "The biggest price drops Reemco observed in Kuwait stores over the last 7 days.",
  digestRule: "Only drops Reemco observed itself are listed; a retailer's strikethrough is never used.",
  digestWatching: "You are watching {product}: it dropped {percent}%.",
  digestMore: "See every drop",
  unsubscribe: "Unsubscribe from this alert",
  footer: "Reemco compares prices across Kuwait stores. You are receiving this email because you asked for a price alert at Reemco.",
  confirmedTitle: "Your price alert is on",
  confirmedBody: "We will email you when {product} drops in price.",
  expiredTitle: "This confirmation link has expired",
  expiredBody: "Subscribe again on the product page to get a fresh link.",
  unsubscribedTitle: "You are unsubscribed",
  unsubscribedBody: "We will stop emailing you about {product}.",
  alreadyUnsubscribedBody: "You were already unsubscribed from {product}.",
  invalidTitle: "This link is not valid",
  invalidBody: "The link is incomplete or was changed. Subscribe again on the product page.",
  backToProduct: "Back to the product",
};

const ar: typeof en = {
  priceDropSubject: "انخفاض السعر: {product} الآن {now} د.ك",
  confirmSubject: "أكّد تنبيه السعر في ريمكو",
  digestSubject: "ملخص عروض ريمكو الأسبوعي: {count} انخفاض سعر موثّق",
  priceAlertTitle: "تنبيه السعر",
  digestTitle: "ملخص العروض الأسبوعي",
  confirmTitle: "نقرة واحدة لتفعيل هذا التنبيه",
  confirmIntro: "أكّد هذا العنوان وسنراسلك عندما يتغير سعر {product}.",
  confirmButton: "تأكيد التنبيه",
  confirmExpiry: "هذا الرابط صالح لمدة 7 أيام.",
  wasLine: "كان {was} د.ك",
  nowLine: "الآن {now} د.ك",
  dropLine: "أقل بنسبة {percent}%",
  observedLine: "رصدنا هذا السعر بأنفسنا في {date}.",
  retailerLine: "المتجر: {retailer}",
  viewProduct: "اطّلع على تاريخ الأسعار",
  buyAt: "افتح في {retailer}",
  digestIntro: "أكبر انخفاضات الأسعار التي رصدها ريمكو في متاجر الكويت خلال آخر 7 أيام.",
  digestRule: "نعرض فقط الانخفاضات التي رصدناها بأنفسنا؛ لا نستخدم سعر الشطب الذي يعلنه المتجر.",
  digestWatching: "تتابع {product}: انخفض بنسبة {percent}%.",
  digestMore: "اطّلع على كل الانخفاضات",
  unsubscribe: "إلغاء الاشتراك في هذا التنبيه",
  footer: "ريمكو يقارن الأسعار بين متاجر الكويت. وصلتك هذه الرسالة لأنك طلبت تنبيه سعر في ريمكو.",
  confirmedTitle: "تنبيه السعر مفعّل",
  confirmedBody: "سنراسلك عندما ينخفض سعر {product}.",
  expiredTitle: "انتهت صلاحية رابط التأكيد",
  expiredBody: "اشترك مرة أخرى من صفحة المنتج للحصول على رابط جديد.",
  unsubscribedTitle: "تم إلغاء الاشتراك",
  unsubscribedBody: "لن نراسلك بعد الآن بخصوص {product}.",
  alreadyUnsubscribedBody: "كنت ملغياً الاشتراك بالفعل من {product}.",
  invalidTitle: "هذا الرابط غير صالح",
  invalidBody: "الرابط ناقص أو تم تعديله. اشترك مرة أخرى من صفحة المنتج.",
  backToProduct: "العودة إلى المنتج",
};

export const ALERT_STRINGS: Record<Locale, typeof en> = { en, ar };

/** Fill `{name}` placeholders with the given values. */
export function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match,
  );
}

/** Escape text for HTML (product titles come from retailers). */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** The title a shopper reads in this locale; never a guessed translation. */
export function titleFor(drop: Pick<AlertDropView, "productTitle" | "productTitleAr">, locale: Locale): string {
  if (locale === "ar") return drop.productTitleAr?.trim() || drop.productTitle;
  return drop.productTitle;
}

function observedDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso.slice(0, 10) : date.toISOString().slice(0, 10);
}

export function productUrl(origin: string, slug: string): string {
  return `${origin}/product/${encodeURIComponent(slug)}`;
}

function shell(locale: Locale, title: string, inner: string, unsubscribeUrl: string | null): string {
  const s = ALERT_STRINGS[locale];
  const dir = locale === "ar" ? "rtl" : "ltr";
  const align = locale === "ar" ? "right" : "left";
  const footer = unsubscribeUrl
    ? `${escapeHtml(s.footer)}<br><a href="${escapeHtml(unsubscribeUrl)}" style="color:#6b7280">${escapeHtml(s.unsubscribe)}</a>`
    : escapeHtml(s.footer);
  return `<!doctype html><html lang="${locale}" dir="${dir}"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:24px;background:#f5f5f4;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#111827">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;padding:24px">
<tr><td dir="${dir}" style="text-align:${align};font-size:16px;line-height:1.5">
${inner}
<hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0">
<p style="font-size:12px;color:#6b7280;margin:0">${footer}</p>
</td></tr></table></td></tr></table></body></html>`;
}

function confirmInner(locale: Locale, productTitle: string, confirmUrl: string): string {
  const s = ALERT_STRINGS[locale];
  return `<h1 style="font-size:20px;margin:0 0 12px">${escapeHtml(s.confirmTitle)}</h1>
<p style="margin:0 0 16px">${escapeHtml(fill(s.confirmIntro, { product: productTitle }))}</p>
<p style="margin:0 0 20px"><a href="${escapeHtml(confirmUrl)}" style="display:inline-block;background:#0f766e;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px">${escapeHtml(s.confirmButton)}</a></p>
<p style="font-size:12px;color:#6b7280;margin:0">${escapeHtml(s.confirmExpiry)}</p>`;
}

/** The confirmation email for a pending subscription. */
export function confirmEmail(input: {
  locale: Locale;
  productTitle: string;
  confirmUrl: string;
  unsubscribeUrl: string;
}): AlertEmail {
  const s = ALERT_STRINGS[input.locale];
  const text = [
    s.confirmTitle,
    "",
    fill(s.confirmIntro, { product: input.productTitle }),
    "",
    `${s.confirmButton}: ${input.confirmUrl}`,
    "",
    s.confirmExpiry,
    "",
    s.footer,
    `${s.unsubscribe}: ${input.unsubscribeUrl}`,
  ].join("\n");
  return {
    subject: s.confirmSubject,
    text,
    html: shell(
      input.locale,
      s.confirmSubject,
      confirmInner(input.locale, input.productTitle, input.confirmUrl),
      input.unsubscribeUrl,
    ),
  };
}

function dropInner(locale: Locale, drop: AlertDropView, origin: string): string {
  const s = ALERT_STRINGS[locale];
  const title = titleFor(drop, locale);
  const href = productUrl(origin, drop.productSlug);
  return `<h1 style="font-size:20px;margin:0 0 4px">${escapeHtml(s.priceAlertTitle)}</h1>
<p style="font-size:18px;font-weight:600;margin:0 0 12px">${escapeHtml(title)}</p>
<p style="margin:0 0 4px"><span style="text-decoration:line-through;color:#6b7280">${escapeHtml(fill(s.wasLine, { was: drop.wasPriceKwd }))}</span></p>
<p style="margin:0 0 4px;font-size:22px;font-weight:700">${escapeHtml(fill(s.nowLine, { now: drop.currentPriceKwd }))} · ${escapeHtml(fill(s.dropLine, { percent: drop.dropPercent }))}</p>
<p style="margin:0 0 4px">${escapeHtml(fill(s.retailerLine, { retailer: drop.retailerName }))}</p>
<p style="font-size:12px;color:#6b7280;margin:0 0 20px">${escapeHtml(fill(s.observedLine, { date: observedDate(drop.observedAt) }))}</p>
<p style="margin:0 0 12px"><a href="${escapeHtml(href)}" style="display:inline-block;background:#0f766e;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px">${escapeHtml(s.viewProduct)}</a></p>
<p style="margin:0"><a href="${escapeHtml(drop.sourceUrl)}" style="color:#0f766e">${escapeHtml(fill(s.buyAt, { retailer: drop.retailerName }))}</a></p>`;
}

/** The alert email for one observed drop. */
export function priceDropEmail(input: {
  locale: Locale;
  drop: AlertDropView;
  origin: string;
  unsubscribeUrl: string;
}): AlertEmail {
  const s = ALERT_STRINGS[input.locale];
  const title = titleFor(input.drop, input.locale);
  const href = productUrl(input.origin, input.drop.productSlug);
  const text = [
    s.priceAlertTitle,
    "",
    title,
    fill(s.wasLine, { was: input.drop.wasPriceKwd }),
    fill(s.nowLine, { now: input.drop.currentPriceKwd }),
    fill(s.dropLine, { percent: input.drop.dropPercent }),
    fill(s.retailerLine, { retailer: input.drop.retailerName }),
    fill(s.observedLine, { date: observedDate(input.drop.observedAt) }),
    "",
    `${s.viewProduct}: ${href}`,
    `${fill(s.buyAt, { retailer: input.drop.retailerName })}: ${input.drop.sourceUrl}`,
    "",
    s.footer,
    `${s.unsubscribe}: ${input.unsubscribeUrl}`,
  ].join("\n");
  return {
    subject: fill(s.priceDropSubject, { product: title, now: input.drop.currentPriceKwd }),
    text,
    html: shell(
      input.locale,
      fill(s.priceDropSubject, { product: title, now: input.drop.currentPriceKwd }),
      dropInner(input.locale, input.drop, input.origin),
      input.unsubscribeUrl,
    ),
  };
}

function digestInner(
  locale: Locale,
  drops: AlertDropView[],
  watched: AlertDropView[],
  origin: string,
): string {
  const s = ALERT_STRINGS[locale];
  const rows = drops
    .map((drop) => {
      const title = titleFor(drop, locale);
      const href = productUrl(origin, drop.productSlug);
      return `<tr><td style="padding:10px 0;border-bottom:1px solid #e5e7eb">
<p style="margin:0 0 2px"><a href="${escapeHtml(href)}" style="color:#111827;text-decoration:none;font-weight:600">${escapeHtml(title)}</a></p>
<p style="margin:0;font-size:14px">${escapeHtml(fill(s.retailerLine, { retailer: drop.retailerName }))}</p>
<p style="margin:0;font-size:14px"><span style="text-decoration:line-through;color:#6b7280">${escapeHtml(fill(s.wasLine, { was: drop.wasPriceKwd }))}</span> · <strong>${escapeHtml(fill(s.nowLine, { now: drop.currentPriceKwd }))}</strong> · ${escapeHtml(fill(s.dropLine, { percent: drop.dropPercent }))}</p>
</td></tr>`;
    })
    .join("\n");
  const watching = watched.length
    ? `<ul style="margin:0 0 16px;padding-${locale === "ar" ? "right" : "left"}:20px">${watched
        .map(
          (drop) =>
            `<li style="margin:0 0 4px">${escapeHtml(
              fill(s.digestWatching, { product: titleFor(drop, locale), percent: drop.dropPercent }),
            )}</li>`,
        )
        .join("")}</ul>`
    : "";
  return `<h1 style="font-size:20px;margin:0 0 12px">${escapeHtml(s.digestTitle)}</h1>
<p style="margin:0 0 16px">${escapeHtml(s.digestIntro)}</p>
${watching}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>
<p style="font-size:12px;color:#6b7280;margin:16px 0 0">${escapeHtml(s.digestRule)}</p>
<p style="margin:16px 0 0"><a href="${escapeHtml(`${origin}/price-drops`)}" style="color:#0f766e">${escapeHtml(s.digestMore)}</a></p>`;
}

/** The weekly digest of validated drops, in the subscriber's locale. */
export function digestEmail(input: {
  locale: Locale;
  drops: AlertDropView[];
  /** The subscriber's watched products that dropped this week. */
  watched: AlertDropView[];
  origin: string;
  unsubscribeUrl: string;
}): AlertEmail {
  const s = ALERT_STRINGS[input.locale];
  const lines = [
    s.digestTitle,
    "",
    s.digestIntro,
    "",
    ...input.watched.map((drop) =>
      fill(s.digestWatching, { product: titleFor(drop, input.locale), percent: drop.dropPercent }),
    ),
    ...(input.watched.length ? [""] : []),
    ...input.drops.flatMap((drop) => [
      titleFor(drop, input.locale),
      `${fill(s.retailerLine, { retailer: drop.retailerName })} · ${fill(s.wasLine, { was: drop.wasPriceKwd })} · ${fill(s.nowLine, { now: drop.currentPriceKwd })} · ${fill(s.dropLine, { percent: drop.dropPercent })}`,
      productUrl(input.origin, drop.productSlug),
      "",
    ]),
    s.digestRule,
    "",
    s.footer,
    `${s.unsubscribe}: ${input.unsubscribeUrl}`,
  ];
  return {
    subject: fill(s.digestSubject, { count: input.drops.length }),
    text: lines.join("\n"),
    html: shell(
      input.locale,
      fill(s.digestSubject, { count: input.drops.length }),
      digestInner(input.locale, input.drops, input.watched, input.origin),
      input.unsubscribeUrl,
    ),
  };
}

export type ConfirmPageStatus =
  | "confirmed"
  | "expired"
  | "unsubscribed"
  | "already_unsubscribed"
  | "invalid";

function page(locale: Locale, title: string, body: string, backUrl: string | null): string {
  const s = ALERT_STRINGS[locale];
  const dir = locale === "ar" ? "rtl" : "ltr";
  const back = backUrl
    ? `<p style="margin:16px 0 0"><a href="${escapeHtml(backUrl)}" style="color:#0f766e">${escapeHtml(s.backToProduct)}</a></p>`
    : "";
  return `<!doctype html><html lang="${locale}" dir="${dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:24px;background:#f5f5f4;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#111827">
<main style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;padding:24px;text-align:${locale === "ar" ? "right" : "left"}">
<h1 style="font-size:20px;margin:0 0 12px">${escapeHtml(title)}</h1>
<p style="margin:0">${escapeHtml(body)}</p>
${back}
<p style="font-size:12px;color:#6b7280;margin:24px 0 0">${escapeHtml(s.footer)}</p>
</main></body></html>`;
}

/** The small HTML page a confirm or unsubscribe link lands on. */
export function alertPage(input: {
  locale: Locale;
  status: ConfirmPageStatus;
  productTitle: string;
  productUrl: string | null;
}): string {
  const s = ALERT_STRINGS[input.locale];
  switch (input.status) {
    case "confirmed":
      return page(
        input.locale,
        s.confirmedTitle,
        fill(s.confirmedBody, { product: input.productTitle }),
        input.productUrl,
      );
    case "expired":
      return page(input.locale, s.expiredTitle, s.expiredBody, input.productUrl);
    case "unsubscribed":
      return page(
        input.locale,
        s.unsubscribedTitle,
        fill(s.unsubscribedBody, { product: input.productTitle }),
        input.productUrl,
      );
    case "already_unsubscribed":
      return page(
        input.locale,
        s.unsubscribedTitle,
        fill(s.alreadyUnsubscribedBody, { product: input.productTitle }),
        input.productUrl,
      );
    default:
      return page(input.locale, s.invalidTitle, s.invalidBody, input.productUrl);
  }
}
