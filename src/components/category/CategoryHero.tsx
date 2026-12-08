import LocaleLink from "@/components/LocaleLink";
import { categoryCopy } from "@/lib/category/copy";
import type { CategoryView } from "@/lib/category/view";

/**
 * The `/c/<slug>` hero (docs/specs/category.md C-01/C-02): the committed
 * category illustration (96 px at 375, 160 px at 1440, never cropped), the H1,
 * the Kuwait scope sentence with the real store count, and up to two trust
 * badges. The warranty badge is only claimed when a loaded offer actually
 * carries an official-agent warranty — an empty or grey-import-only category
 * must not promise it. Server-rendered so the SEO copy is in the HTML.
 */
export function CategoryHero({
  view,
  parent,
}: {
  view: CategoryView;
  /** The department this category sits under, for `/d/<department>/<category>`. */
  parent?: { label: string; href: string };
}) {
  const copy = categoryCopy(view.locale);
  return (
    <header className="mt-3">
      <nav aria-label={copy.breadcrumb} className="text-[12px] text-ink-subtle">
        <ol className="flex list-none items-center gap-1.5 p-0">
          <li>
            <LocaleLink href="/" className="hover:text-primary">
              {copy.breadcrumbHome}
            </LocaleLink>
          </li>
          <li aria-hidden>/</li>
          {parent ? (
            <>
              <li>
                <LocaleLink href={parent.href} className="hover:text-primary">
                  <bdi>{parent.label}</bdi>
                </LocaleLink>
              </li>
              <li aria-hidden>/</li>
            </>
          ) : (
            <>
              <li className="text-ink-muted">{copy.breadcrumb}</li>
              <li aria-hidden>/</li>
            </>
          )}
          <li>
            <bdi className="font-medium text-ink">{view.name}</bdi>
          </li>
        </ol>
      </nav>

      <section className="mt-3 flex flex-col gap-3 rounded-xl bg-brand-50 p-4 md:flex-row md:items-center md:gap-6 md:p-6">
        <span className="flex h-24 w-24 shrink-0 items-center justify-center rounded-[24px] bg-white/70 md:h-40 md:w-40 md:rounded-[32px]">
          <img
            src={view.artSrc}
            alt=""
            width={96}
            height={96}
            className="h-24 w-24 object-contain md:h-40 md:w-40"
          />
        </span>
        <div className="min-w-0">
          <h1 className="text-[26px] font-semibold leading-[1.15] text-ink md:text-[40px] md:leading-[1.08]">
            <bdi>{view.name}</bdi>
          </h1>
          <p className="mt-2 text-[14px] leading-[1.5] text-ink-muted md:text-[15px]">
            <bdi>{view.heroSentence}</bdi>
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            {view.officialAvailable && (
              <span className="inline-flex min-h-8 items-center gap-1.5 rounded-xs bg-surface px-2.5 text-[11.5px] font-semibold text-brand-800 dark:bg-surface-raised dark:text-brand-200">
                <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.8">
                  <path d="M8 1.8 3 3.6v4.2c0 3 2.2 5.1 5 6.4 2.8-1.3 5-3.4 5-6.4V3.6L8 1.8Z" />
                </svg>
                {copy.badgeWarranty}
              </span>
            )}
            <span className="inline-flex min-h-8 items-center gap-1.5 rounded-xs bg-surface px-2.5 text-[11.5px] font-semibold text-ink-muted dark:bg-surface-raised">
              <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.6">
                <path d="M1.5 4h9v6.5h-9zM10.5 6h2.6l1.4 2v2.5h-4z" />
                <circle cx="4" cy="12" r="1.4" />
                <circle cx="12" cy="12" r="1.4" />
              </svg>
              <bdi>{view.deliveryBadge}</bdi>
            </span>
          </div>
        </div>
      </section>
    </header>
  );
}
