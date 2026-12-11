/**
 * The results screen reads the catalog and only the catalog. A host without a
 * catalog (local dev / preview) must serve one honest empty answer, never the
 * retired live fan-out.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getResultsSource } from "./data";

const originalDatabaseUrl = process.env.DATABASE_URL;

beforeEach(() => {
  delete process.env.DATABASE_URL;
});

afterEach(() => {
  if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
});

describe("getResultsSource — catalog only", () => {
  it("serves one settled empty catalog stage on a host without a catalog", async () => {
    const source = await getResultsSource("iphone");
    // One stage: the live fan-out used to return a staged chain.
    expect(source.stages).toHaveLength(1);
    const snapshot = await source.final;
    expect(snapshot.catalog).toBe(true);
    expect(snapshot.settled).toBe(true);
    expect(snapshot.products).toEqual([]);
    expect(snapshot.notes?.[0]?.merchant).toBe("catalog");
  });
});
