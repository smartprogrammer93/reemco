import LocaleLink from "@/components/LocaleLink";
import { categoryCopy } from "@/lib/category/copy";
import type { CategoryView } from "@/lib/category/view";

/**
 * The buying guide (docs/specs/category.md C-05): exactly three concrete
 * decisions, each with a measurable threshold, and each linking to a filtered
 * subset where that facet exists. No marketing prose.
 */
export function CategoryGuide({ view }: { view: CategoryView }) {
  const copy = categoryCopy(view.locale);
  return (
    <section aria-labelledby="category-guide-title" className="mt-8">
      <h2
        id="category-guide-title"
        className="text-[20px] font-semibold leading-[1.25] text-ink md:text-[24px]"
      >
        {copy.guideTitle}
      </h2>
      <p className="mt-1 text-[13px] leading-[1.45] text-ink-subtle">{copy.guideSub}</p>
      <ul className="mt-3 grid list-none gap-3 p-0 md:grid-cols-3 md:gap-5">
        {view.guide.map((item) => (
          <li key={item.title} className="flex">
            <LocaleLink
              href={item.href}
              className="flex h-full flex-col gap-1.5 rounded-lg border border-line bg-surface p-4 shadow-e1 transition-[border-color,box-shadow] duration-[120ms] hover:border-line-strong hover:shadow-e2"
            >
              <span className="text-[14px] font-semibold leading-[1.35] text-ink">{item.title}</span>
              <span className="text-[13px] leading-[1.5] text-ink-muted">{item.body}</span>
            </LocaleLink>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * The category FAQ (C-06): a native `<details>` accordion, so it works with
 * no JavaScript, is keyboard-reachable, and never needs a hydration clock.
 * Four questions cover warranty, delivery, price freshness and returns.
 */
export function CategoryFaq({ view }: { view: CategoryView }) {
  const copy = categoryCopy(view.locale);
  return (
    <section aria-labelledby="category-faq-title" className="mt-8">
      <h2
        id="category-faq-title"
        className="text-[20px] font-semibold leading-[1.25] text-ink md:text-[24px]"
      >
        {copy.faqTitle}
      </h2>
      <div className="mt-3 overflow-hidden rounded-lg border border-line bg-surface">
        {copy.faq.map((item) => (
          <details key={item.question} className="group border-b border-line last:border-b-0">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-4 py-2 text-[14px] font-semibold text-ink [&::-webkit-details-marker]:hidden">
              <span>{item.question}</span>
              <svg
                viewBox="0 0 16 16"
                width="16"
                height="16"
                aria-hidden
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                className="shrink-0 text-ink-subtle transition-transform duration-[120ms] group-open:rotate-45"
              >
                <path d="M8 3v10M3 8h10" />
              </svg>
            </summary>
            <p className="px-4 pb-4 text-[13px] leading-[1.55] text-ink-muted">{item.answer}</p>
          </details>
        ))}
      </div>
    </section>
  );
}
