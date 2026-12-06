import Link from "next/link";
import { catalogDb } from "@/lib/catalog/db";
import { ago, count, stamp } from "@/lib/admin/format";
import {
  aliasCount,
  listAliases,
  loadReviewQueue,
  pendingReviewCount,
  reviewKindCounts,
} from "@/lib/admin/review";
import {
  acceptReview,
  createAlias,
  rejectReview,
  removeAlias,
  saveAlias,
} from "@/app/admin/actions";

/**
 * Plan §3.3 item 6 — `/admin/match`: the matcher's pending review queue
 * (unproven joins, conflicting identities, price outliers, variants and newly
 * seen brands) with an accept/reject decision per item, plus the alias table.
 * Board-auth only (proxy.ts).
 *
 * A decision is applied to the catalog (a conflict is merged, a rejected join
 * is split back off) and cached as a title alias, so the matcher resolves the
 * same pair without asking again.
 */
export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<{ error?: string; done?: string }> };

const DONE_LABEL: Record<string, string> = {
  accepted: "Accepted — the decision is recorded and cached for the matcher.",
  rejected: "Rejected — the decision is recorded and cached for the matcher.",
  "alias-saved": "Alias saved.",
  "alias-deleted": "Alias deleted.",
  "alias-added": "Alias added.",
};

function ActionButton({ label, tone }: { label: string; tone: "primary" | "muted" }) {
  return (
    <button
      type="submit"
      className={
        tone === "primary"
          ? "rounded border border-green-700 bg-green-700 px-2 py-1 text-xs text-white"
          : "rounded border border-neutral-400 bg-white px-2 py-1 text-xs text-neutral-800"
      }
    >
      {label}
    </button>
  );
}

function evidenceLine(evidence: Record<string, unknown> | null): string {
  if (!evidence) return "";
  try {
    return JSON.stringify(evidence).slice(0, 220);
  } catch {
    return "";
  }
}

export default async function MatchPage({ searchParams }: Props) {
  const params = await searchParams;
  const done = typeof params.done === "string" ? DONE_LABEL[params.done] : undefined;
  const error = typeof params.error === "string" ? params.error : undefined;

  let queue;
  let aliases;
  let pendingTotal;
  let kindCounts;
  let aliasTotal;
  try {
    const db = catalogDb();
    queue = await loadReviewQueue(db);
    aliases = await listAliases(db);
    pendingTotal = await pendingReviewCount(db);
    kindCounts = await reviewKindCounts(db);
    aliasTotal = await aliasCount(db);
  } catch (cause) {
    return (
      <section>
        <h1 className="mb-2 text-xl font-semibold">Match review</h1>
        <p className="rounded border border-amber-400 bg-amber-50 p-3 text-sm">
          The catalog database could not be read:{" "}
          {cause instanceof Error ? cause.message : String(cause)}
        </p>
      </section>
    );
  }

  return (
    <section className="space-y-10">
      <div>
        <h1 className="text-xl font-semibold">Match review</h1>
        <p className="mt-1 text-xs text-neutral-600">
          The matcher&apos;s pending queue, read from the catalog database at{" "}
          {stamp(new Date().toISOString())}. Every item carries the evidence that produced it; a
          decision is applied and cached so the pair is never asked again.
        </p>
      </div>

      {done ? (
        <p className="rounded border border-green-600 bg-green-50 p-3 text-sm">{done}</p>
      ) : null}
      {error ? (
        <p className="rounded border border-red-600 bg-red-50 p-3 text-sm">{error}</p>
      ) : null}

      <div>
        <h2 className="text-lg font-semibold">Review queue ({count(pendingTotal)} pending)</h2>
        <p className="mb-2 text-xs text-neutral-600">
          Basis: <code>review_queue.status = &apos;pending&apos;</code> at the read time above
          {Object.keys(kindCounts).length > 0
            ? `: ${Object.entries(kindCounts)
                .map(([kind, n]) => `${kind} ${count(n)}`)
                .join(" · ")}`
            : ""}
          . The newest {queue.length} are shown. Accepting a conflict merges the two products;
          rejecting a join splits the listing back off; every decision is cached as a title alias.
        </p>
        {queue.length === 0 ? (
          <p className="text-sm text-neutral-500">Nothing waiting.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[880px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-neutral-400 text-left text-xs uppercase tracking-wide text-neutral-600">
                  <th className="py-2 pr-3">Kind</th>
                  <th className="py-2 pr-3">Incoming listing</th>
                  <th className="py-2 pr-3">Against</th>
                  <th className="py-2 pr-3">Retailer</th>
                  <th className="py-2 pr-3">Confidence</th>
                  <th className="py-2 pr-3">Why</th>
                  <th className="py-2 pr-3">Queued</th>
                  <th className="py-2 pr-3">Decision</th>
                </tr>
              </thead>
              <tbody>
                {queue.map((item) => (
                  <tr key={item.id} className="border-b border-neutral-200 align-top">
                    <td className="py-2 pr-3 font-medium">{item.kind}</td>
                    <td className="py-2 pr-3">
                      <div className="font-medium">{item.title}</div>
                      {item.productSlug ? (
                        <Link className="text-xs underline" href={`/product/${item.productSlug}`}>
                          {item.productSlug}
                        </Link>
                      ) : null}
                    </td>
                    <td className="py-2 pr-3">
                      {item.candidateTitle ? (
                        <>
                          <div>{item.candidateTitle}</div>
                          {item.candidateSlug ? (
                            <Link className="text-xs underline" href={`/product/${item.candidateSlug}`}>
                              {item.candidateSlug}
                            </Link>
                          ) : null}
                        </>
                      ) : (
                        <span className="text-neutral-500">—</span>
                      )}
                    </td>
                    <td className="py-2 pr-3">{item.retailer ?? "—"}</td>
                    <td className="py-2 pr-3 tabular-nums">
                      {item.confidence === null ? "guard" : item.confidence.toFixed(3)}
                    </td>
                    <td className="py-2 pr-3">
                      <div>{item.reason}</div>
                      {item.evidence ? (
                        <div className="max-w-[320px] break-words text-xs text-neutral-500">
                          {evidenceLine(item.evidence)}
                        </div>
                      ) : null}
                    </td>
                    <td className="py-2 pr-3">{ago(item.createdAt)}</td>
                    <td className="py-2 pr-3">
                      <div className="flex gap-2">
                        <form action={acceptReview}>
                          <input type="hidden" name="id" value={item.id} />
                          <ActionButton label="Accept" tone="primary" />
                        </form>
                        <form action={rejectReview}>
                          <input type="hidden" name="id" value={item.id} />
                          <ActionButton label="Reject" tone="muted" />
                        </form>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div>
        <h2 className="text-lg font-semibold">Aliases ({count(aliasTotal)} cached)</h2>
        <p className="mb-2 text-xs text-neutral-600">
          Spellings the matcher has cached (title, brand, model or LLM decision). Normalized form is
          trimmed, upper-cased and whitespace-collapsed. Editing one reassigns the spelling to a
          product slug. The newest {aliases.length} are shown.
        </p>
        {aliases.length === 0 ? (
          <p className="mb-3 text-sm text-neutral-500">No aliases cached yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[880px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-neutral-400 text-left text-xs uppercase tracking-wide text-neutral-600">
                  <th className="py-2 pr-3">Alias</th>
                  <th className="py-2 pr-3">Product</th>
                  <th className="py-2 pr-3">Kind</th>
                  <th className="py-2 pr-3">Decided by</th>
                  <th className="py-2 pr-3">Edit</th>
                </tr>
              </thead>
              <tbody>
                {aliases.map((alias) => (
                  <tr key={alias.id} className="border-b border-neutral-200 align-top">
                    <td className="py-2 pr-3">
                      <div className="font-medium">{alias.alias}</div>
                      <div className="text-xs text-neutral-500">{alias.normalized}</div>
                    </td>
                    <td className="py-2 pr-3">
                      <Link className="underline" href={`/product/${alias.productSlug}`}>
                        {alias.productTitle}
                      </Link>
                      <div className="text-xs text-neutral-500">{alias.productSlug}</div>
                    </td>
                    <td className="py-2 pr-3">{alias.kind}</td>
                    <td className="py-2 pr-3">
                      {alias.decidedBy}
                      {alias.confidence ? ` · ${alias.confidence}` : ""}
                    </td>
                    <td className="py-2 pr-3">
                      <form action={saveAlias} className="flex flex-wrap items-center gap-2">
                        <input type="hidden" name="id" value={alias.id} />
                        <input
                          name="alias"
                          defaultValue={alias.alias}
                          aria-label="Alias text"
                          className="w-40 rounded border border-neutral-400 px-1 py-0.5 text-xs"
                        />
                        <input
                          name="productSlug"
                          defaultValue={alias.productSlug}
                          aria-label="Product slug"
                          className="w-48 rounded border border-neutral-400 px-1 py-0.5 text-xs"
                        />
                        <ActionButton label="Save" tone="primary" />
                      </form>
                      <form action={removeAlias} className="mt-1">
                        <input type="hidden" name="id" value={alias.id} />
                        <ActionButton label="Delete" tone="muted" />
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <form action={createAlias} className="mt-4 flex flex-wrap items-end gap-2 rounded border border-neutral-300 p-3">
          <label className="text-xs">
            <span className="block text-neutral-600">Alias</span>
            <input
              name="alias"
              required
              className="w-56 rounded border border-neutral-400 px-1 py-0.5 text-sm"
            />
          </label>
          <label className="text-xs">
            <span className="block text-neutral-600">Product slug</span>
            <input
              name="productSlug"
              required
              className="w-64 rounded border border-neutral-400 px-1 py-0.5 text-sm"
            />
          </label>
          <label className="text-xs">
            <span className="block text-neutral-600">Kind</span>
            <select name="kind" className="rounded border border-neutral-400 px-1 py-1 text-sm">
              <option value="title">title</option>
              <option value="brand">brand</option>
              <option value="model">model</option>
              <option value="llm">llm</option>
            </select>
          </label>
          <ActionButton label="Add alias" tone="primary" />
        </form>
      </div>
    </section>
  );
}
