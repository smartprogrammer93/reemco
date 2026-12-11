import { render as baseRender } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { StringsProvider } from "@/components/StringsProvider";
import { getStrings, type Locale } from "@/lib/i18n";

/** Find the locale the tree is being rendered in: the component's own `locale`
 *  prop, wherever it sits (a Suspense boundary or a wrapper may be the root). */
function findLocale(node: unknown, depth = 0): Locale | null {
  if (node == null || depth > 16) return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findLocale(child, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (typeof node !== "object") return null;
  const props = (node as { props?: Record<string, unknown> }).props;
  if (!props) return null;
  if (props.locale === "ar") return "ar";
  if (props.locale === "en") return "en";
  return findLocale(props.children, depth + 1);
}

/**
 * Render a component the way the root layout renders it: with the current
 * document's strings provided. The locale comes from the tree's own `locale`
 * prop (a test that renders an Arabic component asks for Arabic strings), so a
 * test never has to know about the provider.
 */
export function renderWithStrings(
  ui: ReactElement,
  options: Record<string, unknown> = {},
) {
  const locale: Locale = findLocale(ui) ?? "en";
  return baseRender(ui, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <StringsProvider strings={getStrings(locale)}>{children}</StringsProvider>
    ),
    ...options,
  });
}
