"use client";

import { recallCountry, sanitizeCountry } from "@/lib/country";
import { recallShowOutOfStock, sanitizeShowOutOfStock } from "@/lib/stock";
import { type Locale } from "@/lib/i18n";
import { useDocumentLocale } from "@/components/LocaleLink";
import { useProbeTag } from "@/components/ProbeProvider";
import { localeHref } from "@/lib/locale-url";
// REEA-1714 — the URL-borne probe tag rides the search submit (no cookie).
import { PROBE_QUERY_PARAM, carriedProbe } from "@/lib/probe-carry";
import { useStrings } from "@/components/StringsProvider";

/** Direction A search: header 44px input + button inside a two-row 375
 *  header (input ≥200px), hero 52px, inline 44px. defaultValue echoes the
 *  active ?q so the query survives retry (AC5). REEA-279: chrome strings ride
 *  the static EN/AR table; the server-resolved locale comes down as a prop so
 *  first paint and hydration agree. */
export default function SearchForm({
  variant = "inline",
  defaultValue,
  country,
  oos,
  locale,
  probe,
}: {
  variant?: "header" | "hero" | "inline";
  defaultValue?: string;
  /** REEA-170 active country selection from the URL, if any. */
  country?: string | null;
  /** REEA-186 stock selection from the URL (`?oos=`), if any. */
  oos?: string | null;
  /** REEA-279 chrome locale resolved server-side; client chain otherwise. */
  locale?: Locale;
  /** REEA-1714 — the URL-borne probe label this visit carries, if any. */
  probe?: string | null;
}) {
  // REEA-1321 — the form posts to the locale-scoped results address, so a
  // search started on an Arabic page lands on /ar/results (URL is the source
  // of truth); the document locale comes from the layout provider when the
  // caller did not pass one.
  const documentLocale = useDocumentLocale();
  const uiLocale = locale ?? documentLocale;
  const t = useStrings();
  const header = variant === "header";
  const hero = variant === "hero";
  const height = hero ? 52 : 44;
  // REEA-170: the selection rides every search through this hidden field —
  // URL param first, then the same-tab remembered choice — so a new search
  // keeps the filter without re-selecting (no cookies / localStorage).
  const carried = sanitizeCountry(country) ?? recallCountry();
  // REEA-186: same carry-over mechanism for the stock selection — checked
  // ships `oos=1`, unchecked submits the empty value (hide out-of-stock).
  const carriedOos = (sanitizeShowOutOfStock(oos) ?? recallShowOutOfStock()) ?? false;
  // REEA-1714 — a tagged visit submits the SAME tag. An untagged visit has no
  // hidden field at all, so it can never gain a `probe=` (AC3); the value is
  // read from this tab's URL only, never from a cookie/session store (AC5).
  // The document provider is the server-resolved value; an explicit prop wins
  // for callers rendered outside it.
  const documentProbe = useProbeTag();
  const probeTag = carriedProbe(probe ?? documentProbe);
  const formClass = header
    ? "rc-header-search"
    : hero
      ? "rc-hero-search"
      : "flex flex-wrap gap-2 sm:flex-nowrap";
  return (
    <form
      key={`${defaultValue ?? ""}|${carried ?? ""}|${carriedOos ? "1" : ""}|${probeTag ?? ""}`}
      action={localeHref(uiLocale, "/results")}
      method="get"
      className={formClass}
      role="search"
      onSubmit={(e) => {
        // REEA-291 AC4 — read the LIVE location + the remembered slots right
        // at submit so the hidden carry-over fields ship the shopper's current
        // selections with the next query.
        const form = e.currentTarget;
        const live = new URLSearchParams(window.location.search);
        const liveCountry = sanitizeCountry(live.get("c")) ?? recallCountry();
        const liveOos = sanitizeShowOutOfStock(live.get("oos")) ?? recallShowOutOfStock() ?? false;
        const cField = form.elements.namedItem("c") as HTMLInputElement | null;
        const oosField = form.elements.namedItem("oos") as HTMLInputElement | null;
        // REEA-1714 AC1 — a default/empty selection is DISABLED, so the GET
        // submit carries only the params this search actually states. The
        // result is the documented `/results?q=<term>&probe=human` shape, not
        // `/results?c=&oos=&q=…`; the resolution chain reads absent and empty
        // identically, so no behaviour changes.
        if (cField) {
          cField.value = liveCountry ?? "";
          cField.disabled = liveCountry == null;
        }
        if (oosField) {
          oosField.value = liveOos ? "1" : "";
          oosField.disabled = !liveOos;
        }
        // REEA-1714 — take the tag from THIS tab's live address at submit, so
        // a tagged visit keeps it even after an in-app navigation that did not
        // change the server prop; an untagged tab removes the field instead of
        // submitting an empty `probe=` (AC3).
        const liveProbe = carriedProbe(live.get(PROBE_QUERY_PARAM));
        const probeField = form.elements.namedItem(PROBE_QUERY_PARAM) as HTMLInputElement | null;
        if (liveProbe) {
          if (probeField) {
            probeField.value = liveProbe;
          } else {
            const input = document.createElement("input");
            input.type = "hidden";
            input.name = PROBE_QUERY_PARAM;
            input.value = liveProbe;
            form.appendChild(input);
          }
        } else if (probeField) {
          probeField.remove();
        }
      }}
    >
      <input type="hidden" name="c" defaultValue={carried ?? ""} disabled={carried == null} />
      <input type="hidden" name="oos" defaultValue={carriedOos ? "1" : ""} disabled={!carriedOos} />
      <div className="rc-search-field">
        <label className="sr-only" htmlFor={header ? "header-q" : hero ? "hero-q" : "inline-q"}>
          {t.searchLabel}
        </label>
        <input
          id={header ? "header-q" : hero ? "hero-q" : "inline-q"}
          type="search"
          name="q"
          placeholder={t.searchPlaceholder}
          aria-label={t.searchLabel}
          defaultValue={defaultValue}
          autoComplete="off"
          className="focusable"
          style={{ height }}
        />
        <svg className="icon-search" width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden>
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.6-3.6" />
        </svg>
      </div>
      {/* REEA-1714 — rendered only for a tagged visit; an untagged search
          submits no `probe` parameter at all (AC3). */}
      {probeTag ? <input type="hidden" name={PROBE_QUERY_PARAM} defaultValue={probeTag} /> : null}
      <button type="submit" className="btn-primary focusable shrink-0 px-6" style={{ height }}>
        {t.searchButton}
      </button>
    </form>
  );
}
