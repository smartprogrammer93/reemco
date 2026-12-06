import { homeCopy } from "@/lib/home/copy";
import type { Locale } from "@/lib/i18n";

/**
 * "How Reemco works" — exactly three steps (H-19): search, compare the total
 * price, buy at the store. No policy prose, no paragraph longer than two
 * lines. Static, so it paints with the hero.
 */
export function HowItWorks({ locale }: { locale: Locale }) {
  const copy = homeCopy(locale);
  return (
    <section aria-labelledby="home-how-title" className="mt-8 md:mt-12">
      <h2
        id="home-how-title"
        className="text-[20px] font-semibold leading-[1.25] text-ink md:text-[24px]"
      >
        {copy.howTitle}
      </h2>
      <ol className="mt-4 grid list-none grid-cols-1 gap-3 p-0 md:grid-cols-3 md:gap-5">
        {copy.steps.map((step, index) => (
          <li
            key={step.title}
            className="rounded-lg border border-line bg-surface p-4 shadow-e1 md:p-5"
          >
            <span className="numeric inline-flex h-8 w-8 items-center justify-center rounded-pill bg-brand-50 text-[13px] font-bold text-brand-700 dark:bg-brand-950 dark:text-brand-200">
              {index + 1}
            </span>
            <h3 className="mt-3 text-[15px] font-semibold leading-[1.3] text-ink">{step.title}</h3>
            <p className="mt-1 text-[13px] leading-[1.45] text-ink-subtle">{step.body}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
