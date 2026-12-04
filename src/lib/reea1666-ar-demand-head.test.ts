/**
 * REEA-1666 — the AR demand-head panel's wrong-intent head cards.
 *
 * Every title below is a live row the v16 Appendix B panel measured on the
 * served head (`f555565`, 2026-12-04 03:15Z) under `/ar/results?q=<term>`:
 * "Fridge Art: Pretty 'n' Pink" led `ثلاجة`, "روكو دفتر تمارين، «الشمس
 * والبحر»" led `واقي شمس`, "R+Co Television Perfect Hair Shampoo" led
 * `تلفزيون`, "Promate MagGrip … Smartphone Mount" led `جوال`, "Lexar …
 * Laptop Memory" led `لابتوب`, and "Krups Milk Frother" led `حليب`.
 *
 * The test pins the classifier decision that lets each of those lead, not a
 * synthetic guess: a query that names no class fell to `generic` intent, where
 * any title carrying the token was crowned hero.
 */
import { describe, expect, it } from "vitest";
import { latinBridgeDispatch } from "@/lib/relevance";
import {
  classifyProductScope,
  queryIntentOf,
  queryProductClass,
} from "@/lib/scope-gate";

const verdict = (query: string, title: string) => classifyProductScope(query, title);

describe("REEA-1666 — the AR panel's dispatch spellings reach a Kuwait-answered term", () => {
  const DISPATCH: Array<[string, string]> = [
    ["ثلاجة", "refrigerator"],
    ["واقي شمس", "sunscreen"],
    ["تلفزيون", "tv"],
    ["خلاط", "blender"],
    ["ماكينة قهوة", "coffee machine"],
    ["مقلاة هوائية", "air fryer"],
    ["فيتامين سي", "vitamin c"],
    ["حفاضات", "diapers"],
    ["مناديل", "tissues"],
    ["زيت زيتون", "olive oil"],
  ];

  it("bridges every measured AR panel term to the Latin spelling the lanes answer", () => {
    for (const [ar, en] of DISPATCH) {
      expect(latinBridgeDispatch(ar), ar).toBe(en);
    }
  });
});

describe("REEA-1666 — ثلاجة: the refrigerator aisle, not fridge decor", () => {
  it("is a category intent with the refrigerator class", () => {
    expect(queryProductClass("ثلاجة")).toBe("refrigerator");
    expect(queryIntentOf("ثلاجة")).toEqual({ intent: "category", classId: "refrigerator" });
  });

  it("keeps a real refrigerator in the hero band", () => {
    for (const title of [
      "Samsung Refrigerator 500L Silver",
      "Wansa Refrigerator 18 Cft, White, WR18T1-W",
    ]) {
      expect(verdict("ثلاجة", title).scope, title).toBe("hero");
    }
  });

  it("demotes the fridge magnet / art print rows measured at ranks 1-6", () => {
    for (const title of [
      "Fridge Art: Pretty 'n' Pink",
      "Hadab Fridge Magnet, KSA Balloon, Green",
      "Hadab Fridge Magnet Al-Ula Landmarks, Brown",
      "Fridge Magnet Jizan Landmarks, Multicolor",
    ]) {
      const v = verdict("ثلاجة", title);
      expect(v.scope, title).toBe("accessory");
    }
  });
});

describe("REEA-1666 — واقي شمس: the sunscreen product, not an accessory of nothing", () => {
  it("is a category intent, not an accessory query", () => {
    expect(queryIntentOf("واقي شمس").intent).toBe("category");
    expect(queryIntentOf("واقي شمس").classId).toBe("personal-care");
    expect(queryProductClass("واقي شمس")).toBe("personal-care");
  });

  it("keeps the sunscreen cream rows in the hero band", () => {
    for (const title of [
      "نوكس كريم واقي شمس 50 50مل",
      "Vichy Capital Soleil Sunscreen SPF50 50ml",
    ]) {
      expect(verdict("واقي شمس", title).scope, title).toBe("hero");
    }
  });

  it("demotes the exercise notebook measured at rank 1", () => {
    const v = verdict("واقي شمس", "روكو دفتر تمارين، «الشمس والبحر»");
    expect(v.productScope).toBe("accessory");
    // The notebook carries "الشمس" but not "واقي", so it is not a query_token
    // match; the stationery conflict keeps it out of every primary slot.
    expect(v.scope).toBe("related");
  });

  it("keeps a screen protector an accessory query", () => {
    expect(queryIntentOf("واقي شاشة").intent).toBe("accessory");
  });
});

describe("REEA-1666 — تلفزيون: the television aisle, not a shampoo that says Television", () => {
  it("is a category intent with the tv class", () => {
    expect(queryIntentOf("تلفزيون")).toEqual({ intent: "category", classId: "tv" });
  });

  it("keeps a real TV in the hero band", () => {
    for (const title of [
      "Samsung Crystal UHD 4K TV 65 Inch",
      "LG Smart TV 55 Inch 4K OLED",
      // Measured live on the deployed head: a TV that lists "Game Mode" as a
      // feature was demoted to the accessory band by the game complement.
      "TCL 32S5K Television 32 Inch Smart TV QLED HDR 10 Google TV, Dolby Audio, Game Mode, Multiple Eye Care",
    ]) {
      expect(verdict("تلفزيون", title).scope, title).toBe("hero");
    }
  });

  it("demotes the R+Co Television shampoo", () => {
    const v = verdict("تلفزيون", "R+Co Television Perfect Hair Shampoo - 8.5 Oz / 251 ml");
    expect(v.productScope).toBe("consumable");
    expect(v.scope).toBe("related");
  });
});

describe("REEA-1666 — جوال: the phone, not its car mount", () => {
  it("demotes the Promate MagGrip smartphone mount", () => {
    const v = verdict("جوال", "Promate MagGrip Cradleless AC Vent Magnetic Smartphone Mount");
    expect(v.productScope).toBe("accessory");
    expect(v.scope).toBe("accessory");
  });

  it("keeps the phone in the hero band", () => {
    expect(verdict("جوال", "Samsung Galaxy S25 Ultra 256GB Phone").scope).toBe("hero");
  });

  it("demotes a smartphone gimbal (measured at the served head's rank 1)", () => {
    expect(verdict("جوال", "DJI Osmo Mobile 8 Smartphone Gimbal gray").productScope).toBe("accessory");
  });

  it("demotes the tripod/selfie stick measured at the served head's rank 1", () => {
    const title = "HYPHEN Mini Tripod and Selfie Stick Smartphone Camera, HVR-TTS4619 - Black";
    expect(verdict("جوال", title).productScope).toBe("accessory");
    expect(verdict("جوال", title).scope).toBe("accessory");
  });
});

describe("REEA-1666 — لابتوب: the laptop, not its memory module", () => {
  it("demotes the Lexar laptop memory", () => {
    const v = verdict("لابتوب", "Lexar Laptop Memory DDR4 16GB SODIMM");
    expect(v.productScope).toBe("accessory");
    expect(v.scope).toBe("accessory");
  });

  it("keeps a laptop that lists its own RAM/SSD specs in the hero band", () => {
    const title = "HP Laptop, AMD Ryzen 5, 8GB RAM, 512GB SSD, 15.6-Inch, Windows 11 Home";
    expect(verdict("لابتوب", title).scope).toBe("hero");
  });
});

describe("REEA-1666 — حليب: the milk aisle, not a frother / slime toy / makeup tint", () => {
  it("is a category intent with the beverage class", () => {
    expect(queryProductClass("حليب")).toBe("beverage");
    expect(queryIntentOf("حليب").intent).toBe("category");
  });

  it("keeps the milk rows in the hero band", () => {
    for (const title of [
      "Almarai Long Life Milk Full Fat",
      "Nadec Milk Full Fat 1L",
    ]) {
      expect(verdict("حليب", title).scope, title).toBe("hero");
    }
  });

  it("demotes the milk frothers measured on the panel", () => {
    for (const title of [
      "Krups Milk Frother",
      "Smeg Milk Frother,0.17 L,Black",
      "Dexon Milk Frother 500W 300ml DMF1003BK",
      // The deployed shelf's misspelled "Frothre" still names the frother.
      "HiBREW Milk Frothre M2A",
    ]) {
      expect(verdict("حليب", title).productScope, title).toBe("consumable");
    }
  });

  it("demotes the slime toy and the makeup tint that only say milk", () => {
    expect(verdict("حليب", "Milk Tea House Slime Toy Multicolor").productScope).toBe("accessory");
    expect(verdict("حليب", "Milk Makeup Water Jelly Tint").productScope).toBe("consumable");
  });
});

describe("REEA-1666 — the rest of the AR panel's aisles classify as products", () => {
  it("resolves the panel's grocery/pharmacy terms to their aisle", () => {
    expect(queryProductClass("زيت زيتون")).toBe("food");
    expect(queryProductClass("فيتامين سي")).toBe("medicine");
    expect(queryProductClass("مناديل")).toBe("personal-care");
    expect(queryProductClass("حفاضات")).toBe("personal-care");
    expect(queryProductClass("خلاط")).toBe("blender");
    expect(queryProductClass("ماكينة قهوة")).toBe("coffee-machine");
    expect(queryProductClass("مقلاة هوائية")).toBe("air-fryer");
    expect(queryProductClass("مكنسة كهربائية")).toBe("vacuum-cleaner");
  });

  it("keeps the panel's own products in the hero band", () => {
    const ROWS: Array<[string, string]> = [
      ["زيت زيتون", "Almarai Extra Virgin Olive Oil 250 ml"],
      ["فيتامين سي", "Now Vitamin C 1000mg Tablets 100 Tablets"],
      ["مناديل", "Sultan Facial Tissues 200 Sheets"],
      ["حفاضات", "Sanita Bambi Diapers Small Size 2 (3-6 Kg)"],
      ["خلاط", "Philips Blender 4500W 2L"],
      ["ماكينة قهوة", "Wansa Coffee Maker, 900W, 1.8L, CM1091A-CB"],
      ["مقلاة هوائية", "Philips Air Fryer HD9200 4.1L"],
      ["مكنسة كهربائية", "Panasonic Vacuum Cleaner MCCG711A"],
    ];
    for (const [query, title] of ROWS) {
      expect(verdict(query, title).scope, `${query} → ${title}`).toBe("hero");
    }
  });

  it("still demotes a wrong-aisle row under each panel term", () => {
    expect(verdict("زيت زيتون", "Dove Olive Oil Soap 125g").productScope).toBe("consumable");
    expect(verdict("فيتامين سي", "Philips Blender 4500W").productScope).toBe("accessory");
    expect(verdict("مناديل", "Sony WH-1000XM6 Headphones").productScope).toBe("accessory");
    expect(verdict("حفاضات", "Nescafe Coffee 200g").productScope).toBe("consumable");
  });
});

describe("REEA-1666 — the accessory-query and model-query behaviour is unchanged", () => {
  it("keeps an accessory query's rows as accessories", () => {
    expect(queryIntentOf("iphone 17 pro case").intent).toBe("accessory");
    expect(verdict("iphone 17 pro case", "Apple iPhone 17 Pro Silicone Case").scope).toBe("accessory");
  });

  it("keeps an exact-model query a model query", () => {
    expect(queryIntentOf("آيفون 17 برو").intent).toBe("model");
    expect(verdict("آيفون 17 برو", "Apple iPhone 17 Pro 256Gb Silver").scope).toBe("hero");
  });

  it("keeps an unknown brand/word query generic", () => {
    expect(queryIntentOf("panadol").intent).toBe("generic");
    expect(queryIntentOf("zzzzqqq").intent).toBe("generic");
    expect(queryProductClass("panadol")).toBeNull();
  });
});
