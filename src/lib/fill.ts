/**
 * `{placeholder}` substitution for the shopper string tables.
 *
 * Split out of lib/i18n.ts so a client component can fill a template without
 * importing the dictionaries. Pure string work.
 */
export function fill(tpl: string, values: Record<string, string | number>): string {
  return tpl.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? ""));
}
