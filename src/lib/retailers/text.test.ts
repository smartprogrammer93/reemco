import { describe, expect, it } from "vitest";
import { deliveryEtaFromText, warrantyFromText } from "@/lib/retailers/text";

describe("warranty provenance from listing text", () => {
  it("reads the region variants Kuwait retailers publish", () => {
    expect(warrantyFromText("Honor Magic 9 Pro Max (Global)").type).toBe("international");
    expect(warrantyFromText("Samsung Galaxy S25 Ultra - Middle East Version").type).toBe("international");
    expect(warrantyFromText("Sony WH-1000XM5 - International warranty").type).toBe("international");
    expect(warrantyFromText("Canon EOS R50 - Japanese VR").type).toBe("grey_import");
    expect(warrantyFromText("Official agent warranty - ضمان الوكيل").type).toBe("official");
  });

  it("leaves a bare warranty term unknown, because it does not name the agent", () => {
    expect(warrantyFromText("One year warranty").type).toBe("unknown");
    expect(warrantyFromText("Warranty: 14 Days WIBI").type).toBe("unknown");
  });

  it("does not mistake a marketing word for a region variant", () => {
    expect(warrantyFromText("Import your playlist to the new app").type).toBe("unknown");
    expect(warrantyFromText("Global brand, local service").type).toBe("unknown");
  });
});

describe("delivery ETA from listing text", () => {
  it("reads a stated delivery window", () => {
    expect(deliveryEtaFromText("Delivery Availability: Two to Three Days")).toBe("2-3 days");
    expect(deliveryEtaFromText("delivered within 48 working hours")).toBeUndefined();
    expect(deliveryEtaFromText("next day delivery")).toBe("1 day");
    expect(deliveryEtaFromText("same day delivery")).toBe("same day");
  });
});
