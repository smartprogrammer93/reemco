/**
 * EmptyState — no results, no KW offers, product unavailable.
 * Names Kuwait, states the cause and gives one next action; never blames the
 * shopper, never shows a spinner.
 */
export function EmptyState({
  title,
  body,
  actionLabel,
  href,
  illustrationSrc,
}: {
  title: string;
  body: string;
  actionLabel: string;
  href: string;
  illustrationSrc: string;
}) {
  return (
    <section className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-line-strong bg-surface px-5 py-12 text-center">
      <span className="flex h-[120px] w-[120px] items-center justify-center rounded-[30px] bg-canvas">
        <img src={illustrationSrc} alt="" className="h-[84px] w-[84px] object-contain" />
      </span>
      <div role="heading" aria-level={2} className="text-[18px] font-semibold text-ink">{title}</div>
      <p className="max-w-[34ch] text-[13px] leading-[1.55] text-ink-subtle">{body}</p>
      <a
        href={href}
        className="mt-1 inline-flex h-11 items-center justify-center rounded-md bg-primary px-5 text-[13px] font-semibold text-on-primary hover:bg-primary-hover"
      >
        {actionLabel}
      </a>
    </section>
  );
}
