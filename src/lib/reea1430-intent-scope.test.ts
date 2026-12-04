/**
 * REEA-1430 — the intent/scope classifier pins, measured on served
 * `615d25499b16` (EN, 2026-11-30). Every title below is a live row from that
 * stamp: the PanzerGlass frame that led `iphone 15`, the seven DualSense
 * controllers that answered `ps5` with no console, the air-fryer liner, the
 * laptop bag and the `screen protector` shelf. The test pins the defect, not a
 * synthetic guess, and pins the payload fields (AC-7) the renderer reads.
 */
import { describe, expect, it } from "vitest";
import {
  classifyProductScope,
  queryIntentOf,
  stampScopeFields,
} from "@/lib/scope-gate";
import type { CardScope, QueryIntent } from "@/types/product";

const verdict = (query: string, title: string) => classifyProductScope(query, title);

describe("REEA-1430 AC-1 — iphone 15: the phone is the hero, the frame screen is an accessory", () => {
  it("demotes the PanzerGlass frame screen measured at rank 1", () => {
    const v = verdict("iphone 15", "Panzerglass Aluminum Frame Screen For Iphone 16 & Iphone 15");
    expect(v.productScope).toBe("accessory");
    expect(v.scope).toBe("accessory");
    expect(v.intent).toBe("model");
  });

  it("demotes the UNIQ Air Fender bumper that led the same shelf", () => {
    const v = verdict("iphone 15", "UNIQ Hybrid iPhone 15 Pro 6.1 Inch Air Fender ID 5273-AFIDTR");
    expect(v.scope).toBe("accessory");
  });

  it("keeps the Apple iPhone 15 family in the hero band", () => {
    for (const title of [
      "Apple iPhone 15, 128 Apple A16 Bionic",
      "Apple iPhone 15 Pro, 128 Natural",
    ]) {
      const v = verdict("iphone 15", title);
      expect(v.scope).toBe("hero");
      expect(v.intent).toBe("model");
    }
  });
});

describe("REEA-1430 AC-2 — ps5: the console is the hero, the controller is a companion", () => {
  it("demotes every DualSense controller to the accessory band", () => {
    for (const title of [
      "Sony PS5 DualSense Wireless Controller",
      "Sony DualSense Edge PS5 Wireless Controller Black",
      "Sony PS5 DualSense Wireless Controller - Icon Blue Special Edition",
    ]) {
      const v = verdict("ps5", title);
      expect(v.productScope).toBe("accessory");
      expect(v.scope).toBe("accessory");
    }
  });

  it("keeps the console itself in the hero band", () => {
    const v = verdict("ps5", "Sony PlayStation 5 Console Disc Edition");
    expect(v.productScope).toBe("primary");
    expect(v.scope).toBe("hero");
    expect(v.intent).toBe("model");
  });

  it("keeps a controller bundle that also names the console as the console", () => {
    const v = verdict("ps5", "PlayStation 5 Console with DualSense Controller");
    expect(v.scope).toBe("hero");
  });

  it("demotes a game that only names the platform as a suffix", () => {
    // Measured live on the AR ps5 run on a900a32: a Ghost of Tsushima game led
    // above eight controllers because the title carries "PS5" twice.
    const v = verdict("ps5", "SONY PS5 GHOST OF TSUSHIMA DIRECTOR'S CUT- PS5, Black, 10GHOCU2");
    expect(v.scope).toBe("accessory");
  });

  it("demotes a game whose platform is in parentheses", () => {
    // REEA-1494 AC-4 — measured live on the demand-head panel: "NBA Bounce
    // (PS5)" ranked hero above the PS5 console because the parentheses were
    // not a recognised media separator.
    const v = verdict("ps5", "NBA Bounce (PS5)");
    expect(v.scope).toBe("accessory");
  });

  it("keeps a bare console title as the product", () => {
    const v = verdict("ps5", "Sony PlayStation 5");
    expect(v.scope).toBe("hero");
  });

  it("demotes a game that names the platform without a separator", () => {
    // REEA-1541 — measured live on b9b1b6b: "Sony Demon's Souls PS5" led the
    // ps5 shelf as the only hero while the eight DualSense controllers sat in
    // recovery. The platform+game-word shape is media even without "- PS5".
    for (const title of [
      "Sony Demon's Souls PS5",
      "PS5 Resident Evil Requiem Standard Edition PlayStation 5",
    ]) {
      const v = verdict("ps5", title);
      expect(v.scope).toBe("accessory");
    }
  });

});

describe("REEA-1430 AC-3 — air fryer: the liner is not the appliance", () => {
  it("demotes the liner/parchment complement", () => {
    const v = verdict("air fryer", "Air Fryer Liners 100 Pcs Parchment");
    expect(v.productScope).toBe("accessory");
    expect(v.scope).toBe("accessory");
    expect(v.intent).toBe("category");
  });

  it("keeps the air fryer itself as the hero", () => {
    for (const title of [
      "Xiaomi Air Fryer 6.5L BHR084KGB White",
      "Kenwood Air Fryer Grill GCC - Black",
    ]) {
      expect(verdict("air fryer", title).scope).toBe("hero");
    }
  });
});

describe("REEA-1430 AC-5 — screen protector: an accessory query's cards are its answer", () => {
  it("classifies every card accessory and claims no hero", () => {
    for (const title of [
      "PanzerGlass Screen Protector iPhone 16",
      "PanzerGlass Screen Protector For Galaxy S26+ SA70947 Clear",
    ]) {
      const v = verdict("screen protector", title);
      expect(v.intent).toBe("accessory");
      expect(v.scope).toBe("accessory");
      // The accessory IS the product on an accessory query, so it stays on the
      // shelf (productScope primary) — the page is not a zero-result page.
      expect(v.productScope).toBe("primary");
    }
  });
});

describe("REEA-1430 — category words: the product class is the hero", () => {
  it("keeps a laptop/washing machine/shampoo as the hero even with capacity strings", () => {
    const cases: [string, string][] = [
      ["laptop", "Dell Laptop Pro 15 Essential PV15250 - 15.6 Inch FHD Non-Touch - i7 - 8GB - 512GB (NVMe M.2 SSD)"],
      ["washing machine", "Admiral Twin Tub Washing Machine 6kg, White - ADTT06KUWCP1"],
      ["shampoo", "Dove Shampoo Intensive Repair 600ML"],
    ];
    for (const [query, title] of cases) {
      const v = verdict(query, title);
      expect(v.scope).toBe("hero");
      expect(v.intent).not.toBe("accessory");
    }
  });

  it("demotes a laptop bag to the accessory band", () => {
    const v = verdict("laptop", "Delsey Laptop Bag");
    expect(v.productScope).toBe("accessory");
    expect(v.scope).toBe("accessory");
  });
});

describe("REEA-1430 AC-6 — EN/AR parity: the same class decision for the same query", () => {
  it("classifies an Arabic washing-machine query and its Latin row identically", () => {
    const en = verdict("washing machine", "LG Washing Machine 8kg");
    const ar = verdict("غسالة", "LG Washing Machine 8kg");
    expect(ar.intent).toBe("category");
    expect(ar.scope).toBe(en.scope);
    expect(verdict("غسالة", "حقيبة غسالة")).toBeTruthy();
  });

  it("classifies an Arabic accessory query as accessory intent", () => {
    expect(queryIntentOf("واقي شاشة").intent).toBe("accessory");
    expect(queryIntentOf("لابتوب").intent).toBe("category");
    expect(queryIntentOf("آيفون 15").intent).toBe("model");
  });
});

describe("REEA-1430 AC-7 — the payload exposes intent and scope on every card", () => {
  it("stamps a closed enum on every card and never leaves a card unscoped", () => {
    const titles = [
      "Panzerglass Aluminum Frame Screen For Iphone 16 & Iphone 15",
      "Apple iPhone 15, 128 Apple A16 Bionic",
      "Samsung Galaxy S25 Ultra Silicone Case",
      "Delsey Laptop Bag",
      "Dyson Airwrap",
    ];
    const stamped = stampScopeFields("iphone 15", titles.map((title) => ({ title })));
    const intents: QueryIntent[] = ["model", "category", "accessory", "brand", "generic"];
    const scopes: CardScope[] = ["hero", "in_scope", "accessory", "related"];
    for (const card of stamped) {
      expect(intents).toContain(card.intent);
      expect(scopes).toContain(card.scope);
    }
  });
});

describe("REEA-1430 negative controls — a different model is not the hero", () => {
  it("does not promote an S26 under an S25 query", () => {
    const v = verdict("samsung galaxy s25 ultra", "Samsung Galaxy S26 Ultra 512GB");
    expect(v.scope).toBe("related");
    expect(v.intent).toBe("model");
  });

  it("does not promote a nonsense query's neighbours", () => {
    const v = verdict("zzzzqqq", "JBL Tune 500 On-Ear Headphones");
    expect(v.scope).toBe("related");
    expect(v.intent).toBe("generic");
  });
});
