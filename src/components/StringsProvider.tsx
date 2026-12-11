"use client";

import { createContext, useContext, type ReactNode } from "react";
import { en } from "@/lib/i18n-en";
import { pickClientStrings, type ClientStrings } from "@/lib/i18n-client";

/**
 * The document's shopper strings.
 *
 * The root layout resolves the request locale on the server and passes that
 * ONE locale's table here, so an Arabic document carries Arabic strings and an
 * English document carries English ones — the client bundle no longer ships
 * both dictionaries to every page. Only the English table is imported here (as
 * the no-provider fallback for unit tests and error boundaries); the Arabic
 * table is server data and arrives in the RSC payload.
 *
 * The default is "en" for the same reason LocaleLink's default is "en": a
 * component rendered without the provider keeps the strings it had before this
 * change, and no test or error boundary has to know about the provider.
 */
const StringsContext = createContext<ClientStrings>(pickClientStrings(en));

export function StringsProvider({
  strings,
  children,
}: {
  strings: ClientStrings;
  children?: ReactNode;
}) {
  return <StringsContext.Provider value={strings}>{children}</StringsContext.Provider>;
}

/** The current document's shopper strings. */
export function useStrings(): ClientStrings {
  return useContext(StringsContext);
}
