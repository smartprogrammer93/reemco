/**
 * REEA-1335 AC-5 — the rendered card must be a 1200x630 PNG under 300 KB in
 * both locales, with the Arabic variant carrying the RTL/Arabic content.
 */
import { describe, expect, it } from "vitest";
import {
  OG_CARD_HEIGHT,
  OG_CARD_MAX_BYTES,
  OG_CARD_WIDTH,
  clampCardTitle,
  renderShareCardPng,
} from "@/lib/og-image";

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

async function bytesOf(params: Parameters<typeof renderShareCardPng>[0]) {
  const response = await renderShareCardPng(params);
  const buffer = Buffer.from(await response.arrayBuffer());
  return { response, buffer };
}

function pngSize(buffer: Buffer): { width: number; height: number } {
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
  };
}

describe("share card PNG (AC-5)", () => {
  it("renders a 1200x630 image/png under the 300 KB ceiling (EN)", async () => {
    const { response, buffer } = await bytesOf({
      lang: "en",
      surface: "product",
      name: "Apple iPhone 17 Pro 256Gb",
      price: 314.9,
      currency: "KWD",
      min: 314.9,
      max: 331.9,
      retailers: 5,
      ageMinutes: 4,
    });
    expect(response.headers.get("content-type")).toContain("image/png");
    expect([...buffer.subarray(0, 8)]).toEqual(PNG_MAGIC);
    expect(pngSize(buffer)).toEqual({ width: OG_CARD_WIDTH, height: OG_CARD_HEIGHT });
    expect(buffer.length).toBeLessThanOrEqual(OG_CARD_MAX_BYTES);
  });

  it("renders the AR variant at the same geometry and size", async () => {
    const { buffer } = await bytesOf({
      lang: "ar",
      surface: "product",
      name: "آيفون 17 برو 256 جيجابايت",
      price: 314.9,
      currency: "KWD",
      min: 314.9,
      max: 331.9,
      retailers: 5,
      ageMinutes: 4,
    });
    expect([...buffer.subarray(0, 8)]).toEqual(PNG_MAGIC);
    expect(pngSize(buffer)).toEqual({ width: OG_CARD_WIDTH, height: OG_CARD_HEIGHT });
    expect(buffer.length).toBeLessThanOrEqual(OG_CARD_MAX_BYTES);
  });

  it("renders the pending card (no amount) as a valid PNG", async () => {
    const { buffer } = await bytesOf({
      lang: "en",
      surface: "product",
      name: "Keychron V3 Max",
      price: null,
      currency: "KWD",
      min: null,
      max: null,
      retailers: 0,
      ageMinutes: null,
    });
    expect([...buffer.subarray(0, 8)]).toEqual(PNG_MAGIC);
    expect(pngSize(buffer)).toEqual({ width: OG_CARD_WIDTH, height: OG_CARD_HEIGHT });
  });

  it("renders a foreign-currency card at the same geometry", async () => {
    const { buffer } = await bytesOf({
      lang: "en",
      surface: "product",
      name: "Keychron V3 Max",
      price: 3668.92,
      currency: "EGP",
      min: null,
      max: null,
      retailers: 1,
      ageMinutes: 247,
    });
    expect([...buffer.subarray(0, 8)]).toEqual(PNG_MAGIC);
    expect(pngSize(buffer)).toEqual({ width: OG_CARD_WIDTH, height: OG_CARD_HEIGHT });
    expect(buffer.length).toBeLessThanOrEqual(OG_CARD_MAX_BYTES);
  });

  it("caps an overlong title instead of overflowing the canvas", () => {
    const capped = clampCardTitle("x".repeat(300));
    expect(capped.length).toBeLessThanOrEqual(92);
    expect(capped.endsWith("…")).toBe(true);
  });
});
