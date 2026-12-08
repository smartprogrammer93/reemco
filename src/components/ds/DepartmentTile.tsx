import { DepartmentArt } from "./DepartmentArt";
import type { Locale } from "./format";

/**
 * DepartmentTile — the home grid tile (departments plan D2, Talabat-style
 * major-section grid, our own art and tokens).
 *
 * One link. The badge is a real catalog number passed in from the server; when
 * the read has nothing honest to say, the badge is omitted rather than
 * invented. The art is an inline sprite symbol (placeholder until D3a), so the
 * tile adds no image request and cannot shift the layout.
 */
export function DepartmentTile({
  href,
  label,
  symbol,
  badge,
  tone = "brand",
  locale,
}: {
  href: string;
  label: string;
  symbol: string;
  badge?: string;
  tone?: "brand" | "accent";
  locale: Locale;
}) {
  return (
    <a
      href={href}
      className="group flex min-h-[132px] flex-col items-center justify-between gap-2 rounded-xl border border-line bg-surface px-2 py-3 text-center shadow-e1 transition-[border-color,box-shadow,transform] duration-150 hover:-translate-y-0.5 hover:border-line-strong hover:shadow-e2 focus-visible:border-brand-600 md:min-h-[164px] md:px-3 md:py-4"
    >
      <span
        className={`flex h-[52px] w-[52px] items-center justify-center rounded-[18px] md:h-[72px] md:w-[72px] md:rounded-[24px] ${
          tone === "accent" ? "bg-accent-50 text-accent-700" : "bg-brand-50 text-brand-700"
        }`}
      >
        <DepartmentArt symbol={symbol} className="h-8 w-8 md:h-11 md:w-11" />
      </span>
      <span className="flex min-w-0 flex-col items-center gap-1">
        <span className="line-clamp-2 text-[12px] font-semibold leading-[1.25] text-ink md:text-[13.5px]">
          <bdi>{label}</bdi>
        </span>
        {badge ? (
          <span
            className={`numeric inline-flex min-h-5 items-center rounded-pill px-2 text-[10.5px] font-semibold md:text-[11px] ${
              tone === "accent"
                ? "bg-accent-50 text-accent-700"
                : "bg-surface-sunken text-ink-muted"
            }`}
          >
            <bdi>{badge}</bdi>
          </span>
        ) : null}
      </span>
      <span className="sr-only">{locale === "ar" ? "اذهب إلى" : "Go to"}</span>
    </a>
  );
}
