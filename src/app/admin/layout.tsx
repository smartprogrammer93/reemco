import type { Metadata } from "next";
import Link from "next/link";
import "../surfaces.css";
// REEA-1395 — the app sheet is a route-entry import, after surfaces.css so the
// cascade matches the shopper pages. The admin subtree has no page-level sheet
// of its own, so the layout is the entry module here.
import "../globals.css";

/**
 * Internal admin shell. The pages are board-auth only (proxy.ts), English-only
 * by design (they are operator screens, not shopper surfaces) and never
 * indexed.
 */
export const metadata: Metadata = {
  title: "Reemco admin",
  robots: { index: false, follow: false },
};

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-[1200px] px-4 py-8">
      <header className="mb-6 border-b border-neutral-300 pb-3">
        <nav className="flex flex-wrap items-center gap-4 text-sm">
          <span className="font-semibold tracking-wide">Reemco admin</span>
          <Link className="underline" href="/admin/ingest">
            Catalog ingest
          </Link>
          <Link className="underline" href="/admin/match">
            Match review
          </Link>
        </nav>
        <p className="mt-2 text-xs text-neutral-600">
          Board-auth only · not indexed · every figure is read from the catalog database when the
          page loads.
        </p>
      </header>
      {children}
    </div>
  );
}
