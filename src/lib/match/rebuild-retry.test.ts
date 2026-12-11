import { describe, expect, it } from "vitest";
import { chunkErrorIsRetryable, retryRebuildChunk } from "./rematch";

/**
 * The whole-catalog rebuild shares the database with ingest. A chunk that
 * loses a deadlock or a lock timeout is not a bad row, and before this one
 * such batch stopped the pass until the next deploy.
 */
describe("rebuild chunk retry", () => {
  const noSleep = async () => {};

  it("retries a deadlocked chunk and keeps the pass alive", async () => {
    let calls = 0;
    const value = await retryRebuildChunk(
      async () => {
        calls += 1;
        if (calls < 3) throw new Error("deadlock detected");
        return "resolved";
      },
      () => "skipped",
      () => {},
      noSleep,
    );
    expect(value).toBe("resolved");
    expect(calls).toBe(3);
  });

  it("steps over a batch that keeps losing the lock", async () => {
    const value = await retryRebuildChunk(
      async () => {
        throw new Error("canceling statement due to lock timeout");
      },
      () => "skipped",
      () => {},
      noSleep,
    );
    expect(value).toBe("skipped");
  });

  it("does not swallow a real fault", async () => {
    await expect(
      retryRebuildChunk(
        async () => {
          throw new Error('column "pack_size" does not exist');
        },
        () => "skipped",
        () => {},
        noSleep,
      ),
    ).rejects.toThrow("pack_size");
  });

  it("recognises the transient database errors", () => {
    expect(chunkErrorIsRetryable("deadlock detected")).toBe(true);
    expect(chunkErrorIsRetryable("canceling statement due to lock timeout")).toBe(true);
    expect(chunkErrorIsRetryable("could not serialize access due to concurrent update")).toBe(true);
    expect(chunkErrorIsRetryable('relation "offers" does not exist')).toBe(false);
  });
});
