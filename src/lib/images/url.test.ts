/**
 * P1.6 — the image worker's outbound guard.
 *
 * The worker fetches unattended, so the guard is tested directly: https only,
 * no private IP literal, and a hostname that RESOLVES to a private address is
 * refused (the shape check alone cannot see that), with a fail-closed DNS.
 */
import { describe, expect, it } from "vitest";
import {
  assertPublicImageUrl,
  ImageUrlError,
  isPrivateAddress,
  type AddressResolver,
} from "@/lib/images/url";

const publicResolver: AddressResolver = async () => ["151.101.1.91"];
const privateResolver: AddressResolver = async () => ["10.0.0.5"];

async function reasonOf(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
    return "ok";
  } catch (error) {
    if (error instanceof ImageUrlError) return error.reason;
    throw error;
  }
}

describe("P1.6 — private address ranges", () => {
  it.each([
    ["10.1.2.3", true],
    ["172.16.4.4", true],
    ["172.31.255.255", true],
    ["192.168.0.10", true],
    ["127.0.0.1", true],
    ["169.254.169.254", true],
    ["100.64.0.1", true],
    ["0.0.0.0", true],
    ["224.0.0.1", true],
    ["::1", true],
    ["::", true],
    ["fc00::1", true],
    ["fd12:3456::1", true],
    ["fe80::1", true],
    ["::ffff:10.0.0.1", true],
    ["151.101.1.91", false],
    ["8.8.8.8", false],
    ["172.32.0.1", false],
    ["2606:4700::1111", false],
  ])("%s -> private=%s", (address, expected) => {
    expect(isPrivateAddress(address)).toBe(expected);
  });
});

describe("P1.6 — what the worker is allowed to fetch", () => {
  it("accepts a public https image URL", async () => {
    const url = await assertPublicImageUrl("https://cdn.shopify.com/s/files/1/2/a.jpg", publicResolver);
    expect(url.hostname).toBe("cdn.shopify.com");
  });

  it("upgrades an http source to https instead of refusing it", async () => {
    const url = await assertPublicImageUrl("http://cdn.shopify.com/a.jpg", publicResolver);
    expect(url.protocol).toBe("https:");
    expect(url.hostname).toBe("cdn.shopify.com");
  });

  it("refuses a relative source", async () => {
    expect(await reasonOf(() => assertPublicImageUrl("/files/a.jpg", publicResolver))).toBe(
      "not-a-public-https-url",
    );
  });

  it("refuses a private IP literal without resolving it", async () => {
    expect(await reasonOf(() => assertPublicImageUrl("https://10.0.0.5/a.jpg", publicResolver))).toBe(
      "not-a-public-https-url",
    );
    expect(await reasonOf(() => assertPublicImageUrl("https://[::1]/a.jpg", publicResolver))).toBe(
      "not-a-public-https-url",
    );
  });

  it("refuses a public hostname that resolves to a private address", async () => {
    expect(await reasonOf(() => assertPublicImageUrl("https://images.example.com/a.jpg", privateResolver))).toBe(
      "private-address",
    );
  });

  it("refuses when ANY resolved address is private (mixed answer)", async () => {
    const mixed: AddressResolver = async () => ["151.101.1.91", "192.168.1.4"];
    expect(await reasonOf(() => assertPublicImageUrl("https://images.example.com/a.jpg", mixed))).toBe(
      "private-address",
    );
  });

  it("fails closed when DNS fails or returns nothing", async () => {
    const failing: AddressResolver = async () => {
      throw new Error("ENOTFOUND");
    };
    expect(await reasonOf(() => assertPublicImageUrl("https://images.example.com/a.jpg", failing))).toBe(
      "dns-failed",
    );
    const empty: AddressResolver = async () => [];
    expect(await reasonOf(() => assertPublicImageUrl("https://images.example.com/a.jpg", empty))).toBe("dns-empty");
  });
});
