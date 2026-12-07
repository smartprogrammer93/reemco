"use client";

import { useId, useState } from "react";
import { formatKwd, type Locale } from "./format";

export type HistoryPoint = { label: string; value: number };
export type HistorySeries = { days: 30 | 90 | 365; points: HistoryPoint[] };

/**
 * PriceHistoryChart — PDP, below offers.
 * Always LTR (time reads left→right in both languages) even inside RTL.
 * Only prices we observed are plotted; a short history says so instead of
 * drawing a misleading line. The guidance text carries the meaning, so the
 * chart never encodes "good/bad" by colour alone.
 */
export function PriceHistoryChart({
  locale,
  series,
  average,
  guidance,
}: {
  locale: Locale;
  series: HistorySeries[];
  /** Optional fallback; the line is always computed from the plotted points. */
  average?: number;
  guidance: { title: string; body: string };
}) {
  const [active, setActive] = useState<HistorySeries["days"]>(
    series.some((s) => s.days === 90) ? 90 : series[0]?.days ?? 90,
  );
  const gradientId = useId().replace(/[:]/g, "");
  const t =
    locale === "ar"
      ? { title: "سجل الأسعار", days: "يوم", short: "نجمع الأسعار لهذا المنتج حاليًا" }
      : { title: "Price history", days: "days", short: "We are still collecting prices for this product" };

  const current = series.find((s) => s.days === active) ?? series[0];
  const points = current?.points ?? [];
  const W = 560;
  const H = 234;
  const pad = { top: 12, right: 10, bottom: 28, left: 40 };
  const values = points.map((p) => p.value);
  const min = values.length > 0 ? Math.min(...values) : 0;
  const max = values.length > 0 ? Math.max(...values) : 0;
  const span = Math.max(1, max - min);
  const x = (i: number) =>
    pad.left + (i * (W - pad.left - pad.right)) / Math.max(1, points.length - 1);
  const y = (v: number) =>
    pad.top + ((max - v) / span) * (H - pad.top - pad.bottom);
  // The average line is the mean of the plotted points (spec P-06), never a
  // figure from a different window.
  const mean =
    points.length > 0 ? points.reduce((sum, point) => sum + point.value, 0) / points.length : average ?? 0;

  const line = points.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`).join(" ");
  const area =
    points.length > 0
      ? `${line} L${x(points.length - 1).toFixed(1)} ${(H - pad.bottom).toFixed(1)} L${x(0).toFixed(1)} ${(H - pad.bottom).toFixed(1)} Z`
      : "";
  const ticks = points.filter((_, i) => points.length <= 7 || i % Math.ceil(points.length / 6) === 0);
  const avgY = y(mean);
  const last = points[points.length - 1];

  return (
    <section className="rounded-lg border border-line bg-surface p-4 shadow-e1" aria-labelledby={`${gradientId}-title`}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <span id={`${gradientId}-title`} className="text-[15px] font-semibold text-ink">
          {t.title}
        </span>
        <span className="inline-flex gap-1" role="group" aria-label={t.title}>
          {series.map((s) => (
            <button
              key={s.days}
              type="button"
              aria-pressed={s.days === active}
              onClick={() => setActive(s.days)}
              className={`numeric rounded-xs px-1.5 py-0.5 text-[11.5px] ${
                s.days === active ? "bg-surface-sunken font-semibold text-ink" : "text-ink-subtle"
              }`}
            >
              {s.days} {t.days}
            </button>
          ))}
        </span>
      </div>

      {points.length < 2 ? (
        <p className="py-6 text-center text-[12px] text-ink-subtle">{t.short}</p>
      ) : (
        <svg
          viewBox={`0 0 ${W} ${H}`}
          width="100%"
          role="img"
          aria-label={`${t.title}: ${formatKwd(min, locale)} – ${formatKwd(max, locale)}`}
          style={{ direction: "ltr" }}
        >
          <title>{`${t.title} ${current.days} ${t.days}`}</title>
          {[0, 0.25, 0.5, 0.75, 1].map((f) => (
            <line
              key={f}
              x1={pad.left}
              x2={W - pad.right}
              y1={pad.top + f * (H - pad.top - pad.bottom)}
              y2={pad.top + f * (H - pad.top - pad.bottom)}
              stroke="var(--color-line)"
              strokeDasharray="3 4"
            />
          ))}
          <path d={area} fill={`url(#${gradientId}-fill)`} />
          <defs>
            <linearGradient id={`${gradientId}-fill`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--color-brand-700)" stopOpacity="0.16" />
              <stop offset="100%" stopColor="var(--color-brand-700)" stopOpacity="0.02" />
            </linearGradient>
          </defs>
          <path d={line} fill="none" stroke="var(--color-brand-700)" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
          <line
            x1={pad.left}
            x2={W - pad.right}
            y1={avgY}
            y2={avgY}
            stroke="var(--color-accent-500)"
            strokeWidth="1.6"
            strokeDasharray="6 4"
          />
          {last && (
            <circle cx={x(points.length - 1)} cy={y(last.value)} r="6" fill="var(--color-brand-700)" stroke="var(--color-surface)" strokeWidth="3" />
          )}
          {ticks.map((p, i) => {
            const index = points.indexOf(p);
            return (
              <text
                key={`${p.label}-${i}`}
                x={x(index)}
                y={H - 8}
                textAnchor="middle"
                fontSize="11"
                fill="var(--color-ink-subtle)"
              >
                {p.label}
              </text>
            );
          })}
        </svg>
      )}

      <div className="mt-3 flex items-start gap-2 rounded-md bg-deal-50 p-3">
        <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.6" className="mt-0.5 shrink-0 text-deal-600">
          <path d="M10 2.5 2.5 16h15L10 2.5Z" />
          <path d="M10 8v3.5M10 14h.01" />
        </svg>
        <span>
          <span className="block text-[13px] font-semibold text-deal-700 dark:text-deal-600">{guidance.title}</span>
          <span className="block text-[11.5px] text-deal-700 dark:text-deal-600">{guidance.body}</span>
        </span>
      </div>
      {points.length >= 2 && current ? (
        <p className="sr-only">
          {locale === "ar"
            ? `أدنى سعر ${formatKwd(min, locale)} وأعلى سعر ${formatKwd(max, locale)} خلال ${current.days} يومًا.`
            : `Lowest ${formatKwd(min, locale)}, highest ${formatKwd(max, locale)} over ${current.days} days.`}
        </p>
      ) : null}
    </section>
  );
}
