"use client";

import { createContext, useContext, type ReactNode } from "react";

/**
 * REEA-1714 — the URL-borne probe tag for the current document.
 *
 * The server page resolves the tag from ITS request's URL and renders this
 * provider with that value; every client component below (search forms, offer
 * CTAs, product links, the PDP's back/alternatives links) reads it through
 * `useProbeTag()` and appends it to navigation targets with `withProbe`.
 *
 * This is a document-scoped value, not an identity: there is no cookie, no
 * localStorage and no sessionStorage (AC5). A fresh tab that lands without the
 * parameter renders the provider with `null`, so it can never inherit another
 * tab's tag (AC3). During SSR and hydration the value is the server prop, so
 * the first paint already carries the tag in every href and hidden field.
 *
 * Default `null` keeps unit tests and the static-export host on the untagged
 * behaviour; they can opt in by wrapping a component in this provider.
 */
const ProbeContext = createContext<string | null>(null);

export function ProbeProvider({
  probe,
  children,
}: {
  probe?: string | null;
  children: ReactNode;
}) {
  return <ProbeContext.Provider value={probe ?? null}>{children}</ProbeContext.Provider>;
}

/** The probe tag this document was served with, or null when untagged. */
export function useProbeTag(): string | null {
  return useContext(ProbeContext);
}
