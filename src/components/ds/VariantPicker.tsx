"use client";

import { useState } from "react";
import type { Locale } from "./format";

export type VariantOption = {
  value: string;
  label: string;
  disabled?: boolean;
  reason?: string;
  swatch?: string;
  /** Where this option lives. A product page's picker points at each
   *  variant's own page instead of shipping every variant's payload. */
  href?: string;
};

export type VariantGroup = {
  id: string;
  label: string;
  hint?: string;
  kind: "chip" | "swatch";
  options: VariantOption[];
};

/**
 * VariantPicker — PDP storage/colour/size selection.
 * Unavailable variants stay visible and disabled with a reason on focus; the
 * selected state carries a non-colour cue (weight + inset border).
 *
 * An option with an `href` is a link to that variant's own page: the product
 * page paints ONE variant and the picker navigates, so it never ships every
 * variant's offers and history to the browser. Options without an `href` keep
 * the in-place `onChange` behaviour (the design gallery uses that).
 */
export function VariantPicker({
  locale,
  groups,
  onChange,
  initial,
}: {
  locale: Locale;
  groups: VariantGroup[];
  onChange?: (selection: Record<string, string>) => void;
  /** The options the page currently paints, so the picker starts on them. */
  initial?: Record<string, string>;
}) {
  const [selected, setSelected] = useState<Record<string, string>>(initial ?? {});
  const chooseLabel = locale === "ar" ? "اختر" : "Choose";

  const select = (groupId: string, value: string) => {
    const next = { ...selected, [groupId]: value };
    setSelected(next);
    onChange?.(next);
  };

  return (
    <div className="flex flex-col gap-4">
      {groups.map((group) => (
        <fieldset key={group.id} className="border-0 p-0">
          <legend className="mb-2 flex w-full items-baseline justify-between gap-2 text-[13px] font-semibold text-ink">
            <span>{group.label}</span>
            <span className="text-[12px] font-normal text-ink-subtle">{group.hint ?? chooseLabel}</span>
          </legend>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={group.label}>
            {group.options.map((option) => {
              const active = selected[group.id] === option.value;
              const disabled = option.disabled === true;
              const className =
                group.kind === "swatch"
                  ? `relative h-[34px] w-[34px] rounded-pill border-2 border-white ring-1 ${
                      active ? "ring-2 ring-brand-700" : "ring-line-strong"
                    } ${disabled ? "opacity-45" : ""}`
                  : `relative inline-flex min-h-11 items-center rounded-sm border px-3.5 text-[13px] ${
                      active
                        ? "border-brand-700 bg-brand-50 font-semibold text-brand-800 ring-1 ring-inset ring-brand-700 dark:border-brand-300 dark:bg-brand-950 dark:text-brand-200 dark:ring-brand-300"
                        : "border-line-strong bg-surface font-medium text-ink"
                    } ${disabled ? "opacity-45" : ""}`;
              const inner = (
                <>
                  {group.kind === "chip" ? <bdi dir="ltr">{option.label}</bdi> : <span className="sr-only">{option.label}</span>}
                  {disabled && (
                    <span aria-hidden className="absolute left-0 top-1/2 h-px w-full -rotate-[12deg] bg-line-strong" />
                  )}
                </>
              );
              if (option.href) {
                return (
                  <a
                    key={option.value}
                    href={option.href}
                    role="radio"
                    aria-checked={active}
                    aria-current={active ? "page" : undefined}
                    title={disabled ? option.reason : undefined}
                    className={className}
                    style={group.kind === "swatch" ? { backgroundColor: option.swatch ?? "#d6c7b4" } : undefined}
                  >
                    {inner}
                  </a>
                );
              }
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  aria-disabled={disabled || undefined}
                  title={disabled ? option.reason : undefined}
                  disabled={disabled}
                  onClick={() => select(group.id, option.value)}
                  className={className}
                  style={group.kind === "swatch" ? { backgroundColor: option.swatch ?? "#d6c7b4" } : undefined}
                >
                  {inner}
                </button>
              );
            })}
          </div>
        </fieldset>
      ))}
    </div>
  );
}
