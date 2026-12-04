/**
 * REEA-1713 — server-side read of the explicit probe label for pages that
 * need it (the product-detail page records a human-probe first-card sample).
 *
 * The pure predicate lives in lib/probe.ts (client-safe); this module is the
 * only part that touches `next/headers`, so the request-time read stays in the
 * server graph and a prerendered/static host degrades to "no label" instead of
 * failing a render.
 */
import { headers } from "next/headers";
import { PROBE_HEADER, probeLabelOf, type ProbeLabel } from "./probe";

/** Classify the request's explicit probe label, or null when unreadable. */
export async function readProbeLabelFromRequest(
  param?: string | string[] | null,
): Promise<ProbeLabel> {
  try {
    const headersList = await headers();
    return probeLabelOf(headersList.get(PROBE_HEADER), param);
  } catch {
    return probeLabelOf(null, param);
  }
}
