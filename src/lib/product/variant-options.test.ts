import { describe, expect, it } from "vitest";
import { variantAxesOf } from "@/lib/product/variant-options";

/**
 * Golden (REEA-1929): the Moto G77 rows all state 8 GB RAM and 256 GB
 * storage, in several retailer spellings. The picker's storage axis must read
 * the storage, never the first capacity token, which is the RAM.
 */
describe("storage derivation: 8 GB RAM + 256 GB storage", () => {
  it.each([
    "MOTOROLA MOTO G77 256GB 8GB RAM 5G GREEN G77 5G+ 8+256",
    'Motorola Moto G77 - 8GB / 256GB / 6.78" / 5G / Pantone Black Olive - Mobile',
    "Motorola G77 5G Smartphone, 8 GB RAM, 256 GB Storage, Pantone Black Olive, XT2621-4",
    'Motorola Moto G77 5G Phone, Dimensity 6400, 8GB, 256GB, 6.78" AMOLED 120Hz Display - Black',
    "Motorola G77 Dual SIM 5G 8GB RAM 256GB PANTONE Black Olive (Black) with Free Gifts - Middle East Version",
    "iPad Pro 8GB 256GB",
    // The brand word after the capacity must not hide the storage.
    "IMOU Ranger 2C Wi-Fi Indoor Smart Camera, Up to 256GB SD Card Support, Alexa Google Assistant",
  ])("reads 256 GB from %s", (title) => {
    expect(variantAxesOf(null, title).storage).toBe("256 GB");
  });

  it("reads the largest stated capacity on a tablet and a laptop", () => {
    expect(
      variantAxesOf(
        null,
        "Pad 8 Pro 11.2-inch Wi-Fi Tablet 12GB RAM 512GB Gray - Global Version New Xiaomi Pad 8 Pro",
      ).storage,
    ).toBe("512 GB");
    expect(variantAxesOf(null, "Lenovo Legion Pro 9 18Inch 64GB RAM 4TB SSD Gaming Laptop").storage).toBe(
      "4 TB",
    );
    expect(
      variantAxesOf(null, "HP Victus 16.1\" QHD / RTX 4060 8GB VGA / i7 / 64GB / 1TB (NVMe M.2 SSD)").storage,
    ).toBe("1 TB");
  });

  it("keeps the only stated figure when the title names just the RAM", () => {
    expect(variantAxesOf(null, "Samsung Galaxy A06 8GB RAM").storage).toBe("8 GB");
  });

  it("does not read a memory card's capacity as RAM", () => {
    expect(variantAxesOf(null, "Sandisk Extreme Pro MicroSDHC 128GB Memory Card").storage).toBe(
      "128 GB",
    );
  });

  it("prefers the published storage attribute over the title", () => {
    expect(variantAxesOf({ storage: "512 GB" }, "Phone 8GB RAM 256GB").storage).toBe("512 GB");
  });

  it("reads a capacity stated in brackets and a terabyte", () => {
    expect(variantAxesOf(null, "Apple iPhone 17 Pro (256 GB) Black").storage).toBe("256 GB");
    expect(variantAxesOf(null, "Samsung Galaxy S24 Ultra 16GB RAM 1TB").storage).toBe("1 TB");
  });

  // REEA-1926 must not regress: the iPhone 17 Pro 256 GB rows keep their chip.
  it("keeps the iPhone 17 Pro 256 GB Orange and Silver axes", () => {
    expect(variantAxesOf(null, "Apple iPhone 17 Pro 256GB Cosmic Orange").storage).toBe("256 GB");
    expect(variantAxesOf(null, "Apple iPhone 17 Pro 256 GB Silver 5G Apple A19 Pro").storage).toBe(
      "256 GB",
    );
  });
});
