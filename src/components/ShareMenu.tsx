"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type TouchEvent as ReactTouchEvent,
} from "react";
import { createPortal } from "react-dom";
import type { CountryCode } from "@/lib/country";
import { clientLocale, getStrings, type Locale } from "@/lib/i18n";
import { hasPageViewBeenCounted } from "@/lib/page-view-ack";
import { trackEvent } from "@/lib/telemetry";
import { buildPdpShareUrl, buildWhatsAppShare, capShareTitle } from "@/lib/whatsapp-share";
import type { NormalizedProduct } from "@/types/product";

/** A capability store has no external subscription: the value is a constant
 *  read of the browser. The no-op subscribe keeps useSyncExternalStore's
 *  server/client snapshot split without a hydration mismatch. */
const subscribeCapability = () => () => {};
const nativeShareSnapshot = () =>
  typeof navigator !== "undefined" && typeof navigator.share === "function";
const nativeShareServerSnapshot = () => false;

/** Hydration gate for the portal. The server (and the hydration pass) sees
 *  `false`, so the dialog is created only after mount; the trigger and the
 *  no-JS anchor list remain in the server HTML. */
const hydratedSnapshot = () => true;
const hydratedServerSnapshot = () => false;

/**
 * REEA-1361 (Mizan §3.10 / §3.13) — the shopper-facing share affordance.
 *
 * The REEA-1255 implementation was a single WhatsApp anchor: no dialog, no
 * copy-link, no native-share path. This replaces it with one control that
 * opens a real share menu on the same DOM primitive at both breakpoints:
 *
 *  - 375: a bottom sheet (`role=dialog`, `aria-modal`) with the 2px ink top
 *    border, a 32x3px grabber, the 8px mono `SHARE THIS COMPARISON` title,
 *    48px rows carrying icon + label + `LIVE LINK`, the reopen note, a scrim,
 *    and Escape / scrim-tap / swipe-down dismissal with a focus trap.
 *  - 1280: a 240px popover anchored to the 40x40 share control with the `e2`
 *    shadow and 2px radius; Escape closes and returns focus to the trigger.
 *
 * Rows: Copy link (Clipboard API + `aria-live` confirmation), WhatsApp and X.
 * When the browser exposes `navigator.share`, a native-share row is added and
 * copy-link is its fallback (a cancelled native sheet is not a failure).
 *
 * No-JS: a `<noscript>` block renders the plain anchor list (WhatsApp, X) and
 * hides the inert trigger. It is raw HTML on purpose — React treats
 * `<noscript>` as text content, so element children would not survive a
 * client render.
 *
 * Hydration contract: locale and origin are SERVER props (the surfaces resolve
 * both from the request), the canonical URL is built from those props during
 * render, and `navigator.share` capability is resolved in an effect AFTER
 * mount (never during render), so SSR and the first hydration pass agree.
 * Nothing here reads the clock, `Math.random()` or a locale formatter.
 */
export default function ShareMenu({
  product,
  query = "",
  country,
  locale,
  origin = "",
  variant,
  loading = false,
  shareTitle,
  variantDeltaKwd = 0,
  showOutOfStock = false,
}: {
  product: NormalizedProduct;
  /** The query the surface was reached with; omitted on a direct PDP visit. */
  query?: string;
  country?: CountryCode | null;
  locale?: Locale;
  /** Server-resolved site origin (lib/site-origin.ts). */
  origin?: string;
  variant: "card" | "pdp";
  /** True while the PDP collection is still running with no in-stock offer. */
  loading?: boolean;
  /**
   * REEA-1348 — the title the surface actually renders. The PDP passes its
   * variant-aware h1 here, so the WhatsApp/X/native-share text names the
   * SELECTED variant instead of the group's arbitrary member spelling.
   * Absent = the record title (the result card, which has no variant picker).
   */
  shareTitle?: string;
  /**
   * REEA-1348 — the selected variant's KWD-space delta against the variant
   * the surface headlines; the same figure the hero price and the selected
   * chip carry. Applied to KWD offers only; absent/0 changes nothing.
   */
  variantDeltaKwd?: number;
  /**
   * REEA-1322 AC3 — the active results filter state, so a share started on a
   * filtered shelf declares that view (`market=sa` from `country`, and
   * `stock=all` here). The PDP passes nothing (it always shows the full set).
   */
  showOutOfStock?: boolean;
}) {
  const loc = locale ?? clientLocale();
  const t = getStrings(loc);
  const renderedTitle = shareTitle ?? product.title;
  const share = buildWhatsAppShare({
    product,
    query,
    country,
    locale: loc,
    origin,
    shareTitle,
    variantDeltaKwd,
    showOutOfStock,
  });
  const pdpPath = buildPdpShareUrl(
    origin,
    product.productId,
    query,
    loc,
    country,
    showOutOfStock,
  );
  const xText = `${capShareTitle(renderedTitle)} — ${t.shareWaLead}`;
  const xHref = `https://x.com/intent/post?text=${encodeURIComponent(xText)}&url=${encodeURIComponent(pdpPath)}`;

  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  // Client-only capability. `useSyncExternalStore` uses the server snapshot
  // for SSR + hydration and the client snapshot after, so the native-share
  // row cannot cause a React #418 mismatch (no setState-in-effect).
  const canNativeShare = useSyncExternalStore(
    subscribeCapability,
    nativeShareSnapshot,
    nativeShareServerSnapshot,
  );
  // The dialog is portaled to <body> AFTER hydration. It must not stay under
  // the results card: `.result-card:focus-within` applies a translate, which
  // would become the containing block for a fixed-position descendant and
  // park the sheet at the card's bottom instead of the viewport's.
  const hydrated = useSyncExternalStore(
    subscribeCapability,
    hydratedSnapshot,
    hydratedServerSnapshot,
  );

  const dialogId = useId();
  const titleId = `${dialogId}-title`;
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const fallbackRef = useRef<HTMLSpanElement | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchStartY = useRef<number | null>(null);

  const isDesktop = () =>
    typeof window !== "undefined" &&
    (typeof window.matchMedia === "function"
      ? window.matchMedia("(min-width: 641px)").matches
      : window.innerWidth >= 641);

  /** Anchor the 1280 popover to the control's inline-end edge. The CSS vars
   *  are read by the desktop rules; the mobile sheet ignores them. */
  const positionDialog = useCallback((el: HTMLDialogElement, estimatedHeight = 232) => {
    if (typeof window === "undefined") return;
    const trigger = triggerRef.current;
    if (!trigger || !isDesktop()) return;
    const rect = trigger.getBoundingClientRect();
    const measured = el.getBoundingClientRect().height;
    const height = measured > 0 ? measured : estimatedHeight;
    const gap = 6;
    const margin = 8;
    let top = rect.bottom + gap;
    if (top + height > window.innerHeight - margin) {
      top = Math.max(margin, rect.top - height - gap);
    }
    // inline-end distance: right edge in LTR, left edge in RTL, so the
    // popover stays anchored to the control in both directions. Clamp it so
    // a control near the inline-start edge cannot push the 240px panel
    // off-screen on the other side.
    const rtl =
      (typeof document !== "undefined" && document.documentElement.dir === "rtl") || loc === "ar";
    const wanted = rtl ? rect.left : window.innerWidth - rect.right;
    const inlineEnd = Math.max(margin, Math.min(wanted, window.innerWidth - 240 - margin));
    el.style.setProperty("--rc-share-pop-top", `${Math.round(top)}px`);
    el.style.setProperty("--rc-share-pop-inline-end", `${Math.round(inlineEnd)}px`);
  }, [loc]);

  const restoreFocus = useCallback(() => {
    const back = returnFocusRef.current ?? triggerRef.current;
    back?.focus();
  }, []);

  const closeMenu = useCallback(() => setOpen(false), [setOpen]);

  // Open/close the dialog. `showModal()` is what provides the top layer,
  // inert background, native focus trap and Escape handling; the `open`
  // attribute fallback keeps non-native runs (jsdom) on the same contract.
  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    let raf: number | null = null;
    if (open) {
      const active = document.activeElement as HTMLElement | null;
      returnFocusRef.current = active && active !== document.body ? active : triggerRef.current;
      positionDialog(el);
      if (!el.open) {
        if (typeof el.showModal === "function") el.showModal();
        else el.setAttribute("open", "");
      }
      // Re-measure once the browser has laid the panel out, then move focus
      // to the first action so keyboard users land inside the menu.
      raf =
        typeof window.requestAnimationFrame === "function"
          ? window.requestAnimationFrame(() => {
              positionDialog(el);
              el.querySelector<HTMLElement>(".rc-share-row-action")?.focus();
            })
          : null;
      if (raf === null) el.querySelector<HTMLElement>(".rc-share-row-action")?.focus();
    } else if (el.open) {
      if (typeof el.close === "function") el.close();
      else el.removeAttribute("open");
      restoreFocus();
    }
    return () => {
      if (raf !== null && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(raf);
      }
    };
  }, [open, positionDialog, restoreFocus]);

  // Mobile sheet is full-height-ish: the page behind must not scroll.
  useEffect(() => {
    if (!open || isDesktop()) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open]);

  // Copy-failed fallback: reveal the URL and pre-select it so the next action
  // is a paste. Runs only after the failure state commits (no SSR divergence).
  useEffect(() => {
    if (!copyFailed) return;
    const node = fallbackRef.current;
    if (!node || typeof window === "undefined") return;
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    range.selectNodeContents(node);
    selection.removeAllRanges();
    selection.addRange(range);
  }, [copyFailed]);

  useEffect(() => {
    return () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, []);

  function markCopied(): void {
    setCopied(true);
    setCopyFailed(false);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setCopied(false), 4000);
  }

  function canonicalShareUrl(): string {
    // The canonical, locale-aware PDP URL. `origin` is the server-resolved
    // site origin; the browser origin is only a defensive fallback.
    // REEA-1322 AC3 — built from scratch, so the address-bar copy can never
    // carry the clicked-card `o=` seed or a transient `rc_refresh`/`_r`
    // marker; it does carry the declared query and filter state.
    const base =
      origin && origin.trim() !== ""
        ? origin
        : typeof window !== "undefined"
          ? window.location.origin
          : "";
    return buildPdpShareUrl(
      base,
      product.productId,
      query,
      loc,
      country,
      showOutOfStock,
    );
  }

  async function copyLink(): Promise<void> {
    const url = canonicalShareUrl();
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        markCopied();
      } else {
        setCopyFailed(true);
      }
    } catch {
      setCopyFailed(true);
    }
  }

  async function nativeShare(): Promise<void> {
    const data = {
      // REEA-1348 — the OS sheet names the variant the page is showing, not
      // the group's arbitrary member spelling.
      title: capShareTitle(renderedTitle),
      text: t.shareWaLead,
      url: canonicalShareUrl(),
    };
    try {
      await navigator.share(data);
      closeMenu();
    } catch (err) {
      // A dismissed OS sheet (AbortError) is not a failure: do not copy.
      if ((err as { name?: string } | null)?.name === "AbortError") return;
      await copyLink();
    }
  }

  function onTriggerClick(): void {
    if (loading) return;
    const el = dialogRef.current;
    if (el) positionDialog(el);
    setOpen(true);
  }

  const onDialogKeyDown = (e: ReactKeyboardEvent<HTMLDialogElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      closeMenu();
      return;
    }
    if (e.key !== "Tab") return;
    // The trap is an acceptance criterion, so it is enforced explicitly
    // even where the native modal dialog already cycles focus.
    const el = dialogRef.current;
    if (!el) return;
    const focusables = Array.from(
      el.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    );
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const onDialogClick = (e: ReactMouseEvent<HTMLDialogElement>) => {
    // A click on the scrim/backdrop targets the dialog element itself; the
    // panel's content is inside `.rc-share-sheet`, so an inner click bubbles
    // with a different target and does not dismiss.
    if (e.target === dialogRef.current) closeMenu();
  };

  const onTouchStart = (e: ReactTouchEvent<HTMLDivElement>) => {
    touchStartY.current = e.touches[0]?.clientY ?? null;
  };
  const onTouchEnd = (e: ReactTouchEvent<HTMLDivElement>) => {
    const start = touchStartY.current;
    touchStartY.current = null;
    if (start === null) return;
    const end = e.changedTouches[0]?.clientY;
    if (end !== undefined && end - start >= 60) closeMenu();
  };

  // No-JS plain anchor list. Built as raw HTML because React renders
  // `<noscript>` as text content. The rule that hides the inert trigger lives
  // ONCE in the root layout's <noscript> (a per-card <style> here would make
  // the page-weight gate see the same inline sheet many times).
  const noJsHtml = [
    '<div class="rc-share-nojs">',
    `<a href="${escapeAttr(share.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t.shareRowWhatsApp)}</a>`,
    `<a href="${escapeAttr(xHref)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t.shareRowX)}</a>`,
    "</div>",
  ].join("");

  const dialogNode = (
      <dialog
        id={dialogId}
        ref={dialogRef}
        className="rc-share-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={onDialogKeyDown}
        onClick={onDialogClick}
        onCancel={(e) => {
          e.preventDefault();
          closeMenu();
        }}
        onClose={() => {
          setOpen(false);
          restoreFocus();
        }}
      >
        <div
          className="rc-share-sheet"
          onTouchStart={onTouchStart}
          onTouchEnd={onTouchEnd}
        >
          <div className="rc-share-head">
            <span className="rc-share-grabber" aria-hidden />
            <span id={titleId} className="rc-share-title">
              {t.shareSheetTitle}
            </span>
            <button
              type="button"
              className="rc-share-close focusable"
              aria-label={t.shareClose}
              onClick={closeMenu}
            >
              <CloseGlyph />
            </button>
          </div>

          {copied ? (
            <p className="rc-share-toast" role="status" aria-live="polite" data-share-toast>
              {t.shareCopiedToast}
            </p>
          ) : null}

          <ul className="rc-share-rows">
            {canNativeShare ? (
              <li className="rc-share-row">
                <button
                  type="button"
                  className="rc-share-row-action rc-share-row-native focusable"
                  onClick={() => void nativeShare()}
                >
                  <span className="rc-share-row-icon" aria-hidden>
                    <ShareGlyph />
                  </span>
                  <span className="rc-share-row-label">{t.shareRowNative}</span>
                  <span className="rc-share-row-live">{t.shareLiveLink}</span>
                </button>
              </li>
            ) : null}
            <li className="rc-share-row">
              <button
                type="button"
                className="rc-share-row-action rc-share-row-copy focusable"
                onClick={() => void copyLink()}
              >
                <span className="rc-share-row-icon" aria-hidden>
                  <LinkGlyph />
                </span>
                <span className="rc-share-row-label">{t.shareRowCopy}</span>
                <span className="rc-share-row-live">{t.shareLiveLink}</span>
              </button>
            </li>
            <li className="rc-share-row">
              <a
                href={share.href}
                target="_blank"
                rel="noopener noreferrer"
                className="rc-share-row-action focusable"
                data-share-whatsapp="true"
                data-share-message={share.message}
                onClick={() => {
                  // REEA-1396 — a share click is only counted on a page that
                  // counted a shopper page view. The page-view beacon latches
                  // that fact (lib/page-view-ack.ts) after surviving the bot
                  // gate; without it this click is a numerator-only increment
                  // and would break the serve basis (W48: 170 shares vs 24
                  // counted views).
                  if (hasPageViewBeenCounted()) trackEvent({ type: "share_whatsapp" });
                  closeMenu();
                }}
              >
                <span className="rc-share-row-icon" aria-hidden>
                  <WhatsAppGlyph />
                </span>
                <span className="rc-share-row-label">{t.shareRowWhatsApp}</span>
                <span className="rc-share-row-live">{t.shareLiveLink}</span>
              </a>
            </li>
            <li className="rc-share-row">
              <a
                href={xHref}
                target="_blank"
                rel="noopener noreferrer"
                className="rc-share-row-action focusable"
                onClick={closeMenu}
              >
                <span className="rc-share-row-icon" aria-hidden>
                  <XGlyph />
                </span>
                <span className="rc-share-row-label">{t.shareRowX}</span>
                <span className="rc-share-row-live">{t.shareLiveLink}</span>
              </a>
            </li>
          </ul>

          {copyFailed ? (
            <output className="rc-share-fallback">
              <span className="rc-share-fallback-prompt">{t.shareCopyFailed}</span>
              <span ref={fallbackRef} className="rc-share-fallback-url">
                {canonicalShareUrl()}
              </span>
            </output>
          ) : null}

          <p className="rc-share-note">{t.shareNote}</p>
        </div>
      </dialog>
  );

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`rc-share-trigger rc-share-trigger--${variant} focusable`}
        aria-label={loading ? t.shareWaLoadingAria : t.shareMenuAria}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={dialogId}
        aria-disabled={loading ? "true" : undefined}
        title={loading ? t.shareWaLoadingAria : t.shareMenuAria}
        data-share-trigger="true"
        onClick={onTriggerClick}
      >
        <ShareGlyph />
      </button>

      {hydrated ? createPortal(dialogNode, document.body) : null}

      <noscript dangerouslySetInnerHTML={{ __html: noJsHtml }} />
    </>
  );
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttr(value: string): string {
  return escapeHtml(value).replace(/"/g, "&quot;");
}

function ShareGlyph() {
  return (
    <svg
      width={18}
      height={18}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      focusable="false"
    >
      <circle cx="6" cy="12" r="2.2" />
      <circle cx="17" cy="6" r="2.2" />
      <circle cx="17" cy="18" r="2.2" />
      <path d="m8 11 7-4M8 13l7 4" />
    </svg>
  );
}

function LinkGlyph() {
  return (
    <svg
      width={18}
      height={18}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      focusable="false"
    >
      <path d="M10.5 13.5a4 4 0 0 0 5.66 0l2.34-2.34a4 4 0 0 0-5.66-5.66l-1.17 1.17" />
      <path d="M13.5 10.5a4 4 0 0 0-5.66 0L5.5 12.84a4 4 0 0 0 5.66 5.66l1.17-1.17" />
    </svg>
  );
}

function WhatsAppGlyph() {
  return (
    <svg
      width={18}
      height={18}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden
      focusable="false"
    >
      <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z" />
    </svg>
  );
}

function XGlyph() {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden
      focusable="false"
    >
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231 5.451-6.231Zm-1.161 17.52h1.833L7.084 4.126H5.117L17.083 19.77Z" />
    </svg>
  );
}

function CloseGlyph() {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      aria-hidden
      focusable="false"
    >
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}
