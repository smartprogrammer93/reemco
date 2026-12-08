import { describe, expect, it } from "vitest";
import { searchClock, serverTimingHeader } from "./search-timing";

describe("catalog search timing", () => {
  it("accumulates phases across attempts and reports a total", async () => {
    const clock = searchClock();
    await clock.run("candidates", async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    clock.countAttempt();
    await clock.run("offers", async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    clock.countAttempt();
    const timings = clock.finish();
    expect(timings.candidatesMs).toBeGreaterThanOrEqual(4);
    expect(timings.offersMs).toBeGreaterThanOrEqual(4);
    expect(timings.attempts).toBe(2);
    expect(timings.totalMs).toBeGreaterThanOrEqual(timings.candidatesMs + timings.offersMs);
  });

  it("counts a failed phase before rethrowing, so an error is not hidden", async () => {
    const clock = searchClock();
    await expect(
      clock.run("drops", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(clock.finish().dropsMs).toBeGreaterThanOrEqual(0);
  });

  it("publishes the total first and the phases as Server-Timing metrics", () => {
    const header = serverTimingHeader({
      scopeMs: 1,
      departmentsMs: 2,
      candidatesMs: 20,
      offersMs: 30,
      dropsMs: 4,
      imagesMs: 5,
      statsMs: 6,
      rankMs: 7,
      attempts: 1,
      totalMs: 73,
    });
    expect(header.startsWith("catalog;dur=73")).toBe(true);
    expect(header).toContain("candidates;dur=20");
    expect(header).toContain("enrich;dur=15");
    // Numbers only: no query text, no ids.
    expect(header).toMatch(/^[a-z]+;dur=\d+(, [a-z]+;dur=\d+)+$/);
  });
});
