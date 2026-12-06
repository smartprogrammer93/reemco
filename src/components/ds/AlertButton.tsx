"use client";

import { useId, useState } from "react";
import type { Locale } from "./format";

export type AlertState = "default" | "created" | "loading";

const copy = {
  en: {
    create: "Create alert",
    created: "Alert created",
    edit: "Edit",
    channel: "Send me price drops by",
    email: "Email",
    whatsapp: "WhatsApp",
    optional: "Optional — dismiss any time.",
  },
  ar: {
    create: "إنشاء تنبيه",
    created: "تم إنشاء التنبيه",
    edit: "تعديل",
    channel: "أرسل لي انخفاضات الأسعار عبر",
    email: "البريد الإلكتروني",
    whatsapp: "واتساب",
    optional: "اختياري — يمكنك الإلغاء في أي وقت.",
  },
} as const;

/**
 * AlertButton — PDP price alert.
 * At most one saffron-filled control per viewport: the outlined variant exists
 * for screens that already carry a saffron deal flag. Success is announced
 * politely; one channel is chosen at a time.
 */
export function AlertButton({
  locale,
  variant = "filled",
  initialState = "default",
}: {
  locale: Locale;
  variant?: "filled" | "outline";
  initialState?: AlertState;
}) {
  const t = copy[locale];
  const id = useId().replace(/[:]/g, "");
  const [state, setState] = useState<AlertState>(initialState);
  const [channel, setChannel] = useState<"email" | "whatsapp">("email");
  const [status, setStatus] = useState("");

  const base =
    "inline-flex min-h-11 items-center justify-center gap-2 rounded-md px-4 text-[13px] font-semibold";
  const look =
    variant === "filled"
      ? "bg-accent-500 text-on-accent hover:bg-accent-600"
      : "border border-accent-500 bg-surface text-accent-700 hover:bg-accent-50 dark:text-accent-300";

  const create = () => {
    setState("loading");
    setStatus(locale === "ar" ? "جارٍ إنشاء التنبيه…" : "Creating your alert…");
    setState("created");
    setStatus(locale === "ar" ? "تم إنشاء التنبيه" : "Alert created");
  };

  if (state === "created") {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <span className="inline-flex min-h-11 items-center gap-2 rounded-md border border-deal-600 bg-deal-50 px-4 text-[13px] font-semibold text-deal-700 dark:text-deal-600">
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden fill="none" stroke="currentColor" strokeWidth="2">
            <path d="m3 8.5 3.2 3L13 4.5" />
          </svg>
          {t.created}
        </span>
        <button
          type="button"
          onClick={() => setState("default")}
          className="min-h-11 px-1 text-[13px] font-semibold text-brand-700 underline-offset-4 hover:underline"
        >
          {t.edit}
        </button>
        <span aria-live="polite" className="sr-only">{status}</span>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <fieldset className="border-0 p-0">
        <legend className="mb-1 text-[12px] text-ink-muted">{t.channel}</legend>
        <div className="flex flex-wrap gap-2" role="radiogroup">
          {(["email", "whatsapp"] as const).map((value) => (
            <label key={value} className="inline-flex min-h-11 items-center gap-2 text-[13px] text-ink">
              <input
                type="radio"
                name={`channel-${id}`}
                value={value}
                checked={channel === value}
                onChange={() => setChannel(value)}
                className="h-4 w-4 accent-[var(--color-primary)]"
              />
              {t[value]}
            </label>
          ))}
        </div>
      </fieldset>
      <button
        type="button"
        onClick={create}
        disabled={state === "loading"}
        aria-busy={state === "loading"}
        className={`${base} ${look} ${state === "loading" ? "opacity-60" : ""}`}
      >
        {state === "loading" && (
          <span aria-hidden className="h-[18px] w-[18px] animate-spin rounded-pill border-2 border-current border-t-transparent" />
        )}
        {t.create}
      </button>
      <span className="text-[11px] text-ink-subtle">{t.optional}</span>
      <span aria-live="polite" className="sr-only">{status}</span>
    </div>
  );
}
