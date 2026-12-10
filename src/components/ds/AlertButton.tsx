"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { shopperCopy } from "@/lib/shopper-copy";
import type { Locale } from "./format";

export type AlertState = "default" | "created" | "loading";

/**
 * The email the shopper last used, so a return visit can show the alert it
 * already has instead of an empty button. One short string, on this device
 * only — no account, no profile.
 */
const EMAIL_STORAGE_KEY = "rc_alert_email";

function validEmail(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

/**
 * AlertButton — the PDP price alert (plan §5.3 item 3 / §5.4, design system
 * §8), wired to the real subscription API (`/api/alerts`).
 *
 * Email is the only channel the backend runs today (plan §5.4: "email first,
 * then WhatsApp Business"), so the control asks for one channel and says so in
 * one quiet line rather than offering a WhatsApp choice that goes nowhere.
 *
 * States: default (44 px saffron fill, or the outlined variant when the page
 * already carries a saffron deal flag), form, submitting, created (deal-green
 * outline + Edit), and a plain error that keeps what the shopper typed.
 * Success is announced politely; the alert is optional and dismissible.
 *
 * Hydration safety: the first paint is always `initialState`, and the stored
 * email / existing subscription are read in an effect after mount. No clock, no
 * random value, no locale formatter in render.
 *
 * Omitting `product` means the design specimen on `/design`: it keeps the
 * original local success behaviour and makes no request.
 */
export function AlertButton({
  locale,
  variant = "filled",
  product,
  initialState = "default",
}: {
  locale: Locale;
  variant?: "filled" | "outline";
  /** Catalog identity (product id or slug) to subscribe to. */
  product?: string;
  /** Specimen only: paint this state without a request. */
  initialState?: AlertState;
}) {
  const t = shopperCopy(locale);
  const id = useId().replace(/[:]/g, "");
  const [state, setState] = useState<AlertState>(initialState);
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [kind, setKind] = useState<"any_drop" | "target_price">("any_drop");
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const emailRef = useRef<HTMLInputElement | null>(null);

  // A returning shopper: prefill their address and show the alert they already
  // have for this product, when the API can tell us.
  useEffect(() => {
    if (!product) return;
    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem(EMAIL_STORAGE_KEY);
    } catch {
      stored = null;
    }
    if (!stored || !validEmail(stored)) return;
    // Prefilling happens inside the request callbacks, not synchronously in the
    // effect body, so a mount cannot cascade an extra render.
    let cancelled = false;
    fetch(`/api/alerts?product=${encodeURIComponent(product)}&email=${encodeURIComponent(stored)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            ok?: boolean;
            status?: string;
            kind?: string;
            targetPriceKwd?: string | null;
            changePending?: boolean;
          } | null,
        ) => {
          if (cancelled) return;
          setEmail(stored);
          if (!data?.ok) return;
          if (data.status === "confirmed" || data.status === "pending") {
            setState("created");
            setNotice(
              data.changePending
                ? t.alertPending
                : data.status === "confirmed"
                  ? t.alertConfirmed
                  : t.alertPending,
            );
            if (data.kind === "target_price") {
              setKind("target_price");
              if (data.targetPriceKwd) setTarget(String(data.targetPriceKwd));
            }
          }
        },
      )
      .catch(() => {
        // The button stays usable; the shopper can still create an alert.
        if (!cancelled) setEmail(stored as string);
      });
    return () => {
      cancelled = true;
    };
  }, [product, t.alertConfirmed, t.alertPending]);

  useEffect(() => {
    if (open) emailRef.current?.focus();
  }, [open]);

  const look =
    variant === "filled"
      ? "bg-accent-500 text-on-accent hover:bg-accent-600"
      : "border border-accent-500 bg-surface text-accent-700 hover:bg-accent-50 dark:text-accent-300";
  const base =
    "inline-flex min-h-11 items-center justify-center gap-2 rounded-md px-4 text-[13px] font-semibold";

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    const address = email.trim();
    if (!validEmail(address)) {
      setError(t.alertInvalidEmail);
      emailRef.current?.focus();
      return;
    }
    const targetValue = Number(target);
    if (kind === "target_price" && (!Number.isFinite(targetValue) || targetValue <= 0)) {
      setError(t.alertInvalidTarget);
      return;
    }
    if (!product) {
      // Design specimen: no request, just the state.
      setState("created");
      setNotice(t.alertConfirmed);
      setOpen(false);
      return;
    }
    setBusy(true);
    setNotice(t.alertSubmitting);
    try {
      const res = await fetch("/api/alerts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          product,
          email: address,
          kind,
          ...(kind === "target_price" ? { targetPriceKwd: targetValue } : {}),
          locale,
        }),
      });
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; status?: string; code?: string; changePending?: boolean }
        | null;
      if (res.ok && data?.ok) {
        try {
          window.localStorage.setItem(EMAIL_STORAGE_KEY, address);
        } catch {
          // Not fatal: the alert exists on the server either way.
        }
        setState("created");
        setNotice(
          data.changePending
            ? t.alertPending
            : data.status === "confirmed"
              ? t.alertConfirmed
              : t.alertPending,
        );
        setOpen(false);
      } else if (res.status === 503) {
        setError(t.alertUnavailable);
      } else if (res.status === 404 || data?.code === "product_not_found") {
        setError(t.alertNotFound);
      } else if (data?.code === "invalid_email") {
        setError(t.alertInvalidEmail);
      } else if (data?.code === "invalid_target") {
        setError(t.alertInvalidTarget);
      } else {
        setError(t.alertFailed);
      }
    } catch {
      setError(t.alertFailed);
    } finally {
      setBusy(false);
      setNotice("");
    }
  };

  const bell = (
    <svg viewBox="0 0 24 24" width={17} height={17} aria-hidden fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
      <path d="M18 8.5a6 6 0 1 0-12 0c0 4.2-1.5 5.5-1.5 5.5h15S18 12.7 18 8.5Z" />
      <path d="M10.2 18a2 2 0 0 0 3.6 0" />
    </svg>
  );

  return (
    <div className="flex flex-col gap-3">
      {state === "created" ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex min-h-11 items-center gap-2 rounded-md border border-deal-600 bg-deal-50 px-4 text-[13px] font-semibold text-deal-700 dark:bg-deal-700/25 dark:text-deal-100">
            <svg viewBox="0 0 16 16" width={16} height={16} aria-hidden fill="none" stroke="currentColor" strokeWidth={2}>
              <path d="m3 8.5 3.2 3L13 4.5" />
            </svg>
            {t.alertCreatedBadge}
          </span>
          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            className="min-h-11 px-1 text-[13px] font-semibold text-primary underline-offset-4 hover:underline"
            aria-expanded={open}
            aria-controls={`alert-form-${id}`}
          >
            {t.alertEdit}
          </button>
        </div>
      ) : !open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-expanded={false}
          aria-controls={`alert-form-${id}`}
          className={`${base} ${look}`}
        >
          {bell}
          {t.alertCreate}
        </button>
      ) : null}

      {open && (
        <form
          id={`alert-form-${id}`}
          onSubmit={submit}
          noValidate
          className="flex flex-col gap-3 rounded-md border border-line bg-surface-sunken p-3"
        >
          <label className="flex flex-col gap-1 text-[12px] font-medium text-ink-muted">
            {t.alertEmailLabel}
            <input
              ref={emailRef}
              type="email"
              name="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder={t.alertEmailPlaceholder}
              autoComplete="email"
              inputMode="email"
              dir="ltr"
              required
              aria-invalid={error === t.alertInvalidEmail || undefined}
              className="min-h-11 rounded-sm border border-line-strong bg-surface px-3 text-[14px] text-ink placeholder:text-ink-subtle"
            />
          </label>

          <fieldset className="border-0 p-0">
            <legend className="mb-1 text-[12px] font-medium text-ink-muted">{t.alertKindLabel}</legend>
            <div className="flex flex-col gap-1">
              {(
                [
                  ["any_drop", t.alertKindAny],
                  ["target_price", t.alertKindTarget],
                ] as const
              ).map(([value, label]) => (
                <label key={value} className="inline-flex min-h-11 items-center gap-2 text-[13px] text-ink">
                  <input
                    type="radio"
                    name={`alert-kind-${id}`}
                    value={value}
                    checked={kind === value}
                    onChange={() => setKind(value)}
                    className="h-4 w-4 accent-[var(--color-primary)]"
                  />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>

          {kind === "target_price" && (
            <label className="flex flex-col gap-1 text-[12px] font-medium text-ink-muted">
              {t.alertTargetLabel}
              <input
                type="number"
                name="targetPriceKwd"
                value={target}
                onChange={(event) => setTarget(event.target.value)}
                placeholder={t.alertTargetPlaceholder}
                min="0.001"
                step="0.001"
                inputMode="decimal"
                dir="ltr"
                className="min-h-11 rounded-sm border border-line-strong bg-surface px-3 text-[14px] text-ink placeholder:text-ink-subtle"
              />
            </label>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" disabled={busy} aria-busy={busy} className={`${base} ${look} ${busy ? "opacity-60" : ""}`}>
              {busy && (
                <span aria-hidden className="h-[18px] w-[18px] animate-spin rounded-pill border-2 border-current border-t-transparent" />
              )}
              {busy ? t.alertSubmitting : t.alertSubmit}
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="min-h-11 px-1 text-[13px] font-semibold text-ink-muted underline-offset-4 hover:underline"
            >
              {t.alertCancel}
            </button>
          </div>

          {error && (
            <p role="alert" className="text-[13px] text-danger-600">
              {error}
            </p>
          )}

          <p className="text-[11.5px] text-ink-subtle">{t.alertOptional}</p>
          <p className="text-[11.5px] text-ink-subtle">{t.alertChannelNote}</p>
        </form>
      )}

      <span aria-live="polite" className="sr-only">
        {notice}
      </span>
    </div>
  );
}
