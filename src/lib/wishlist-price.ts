/**
 * What changed between the price a shopper saved and the shelf price now.
 *
 * The saved price is a memory, so the change is stated against it explicitly;
 * a missing live price is "unknown", never "same" and never a stale number
 * presented as current.
 */
export type LivePrice = { total: number; storeCount: number } | null;

export type SavedPriceChange =
  | { kind: "drop"; amount: number }
  | { kind: "rise"; amount: number }
  | { kind: "same" }
  | { kind: "unknown" };

/** KWD 3 dp, so a KD 0.0001 float wobble never reads as a price change. */
function kwd(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function savedPriceChange(saved: number, live: LivePrice): SavedPriceChange {
  if (!live || !Number.isFinite(live.total) || !Number.isFinite(saved)) return { kind: "unknown" };
  const diff = kwd(live.total - saved);
  if (diff < 0) return { kind: "drop", amount: kwd(-diff) };
  if (diff > 0) return { kind: "rise", amount: diff };
  return { kind: "same" };
}
