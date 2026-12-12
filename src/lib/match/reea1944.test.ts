/**
 * REEA-1944 — the transmitter count of a wireless-mic kit is a hard form axis.
 *
 * One model name (the DJI Mic Mini 2) is sold as a 1 TX + 1 RX kit and as a
 * 2 TX + 1 RX + charging case kit, and the canonical model line folds both to
 * the same words ("tx1"), so the title's own count is the only evidence that
 * separates them. These are the gate's own answers on the titles the Kuwait
 * stores publish.
 */
import { describe, expect, it } from "vitest";
import { axesOf, isVariantOf, matchAttributes, sameFamily, sameSkuForCatalog } from "./attributes";
import { joinBlock } from "./join-guard";

const TWO_TX = "DJI Mic Mini 2 (2 TX + 1 RX + Charging Case)";
const ONE_TX = "DJI Mic Mini 2 (1 TX + 1 Mobile RX + Charging Case)";
const ONE_TX_BARE = "DJI Mic Mini 2 (1 TX + 1 RX)";

describe("the transmitter count is a form axis", () => {
  it("reads the count from every spelling the stores print", () => {
    expect(axesOf(TWO_TX).transmitters).toBe("2");
    expect(axesOf(ONE_TX).transmitters).toBe("1");
    expect(axesOf("DJI Mic Mini 2 Wireless Microphone, 2 Transmitters, 1 Mobile Receiver, Charging Case").transmitters).toBe("2");
    expect(axesOf("DJI Mic Mini 200 1TX 1RX").transmitters).toBe("1");
    expect(axesOf("DJI Mic Mini 2 - 2 TX + 1 RX + Charging Case").transmitters).toBe("2");
    // A single transmitter sold on its own, and a title that states no count,
    // are unknown — not a third kit.
    expect(axesOf("DJI Mic Mini 2 Transmitter, Noise Cancellation, Wireless").transmitters).toBe("");
    expect(axesOf("DJI Mic Mini 2, Microphone, Black").transmitters).toBe("");
  });

  it("refuses the join across a stated 1 and a stated 2", () => {
    expect(sameSkuForCatalog(matchAttributes(TWO_TX), matchAttributes(ONE_TX))).toBe(false);
    expect(joinBlock({ title: TWO_TX }, { title: ONE_TX })).toBe("product-type");
  });

  it("still joins the same kit across two stores", () => {
    const noon = matchAttributes(TWO_TX);
    const astore = matchAttributes("DJI Mic Mini 2 (2 TX + 1 Mobile RX + Charging Case)");
    expect(sameSkuForCatalog(noon, astore)).toBe(true);
    expect(joinBlock({ title: TWO_TX }, { title: "DJI Mic Mini 2 (2 TX + 1 Mobile RX + Charging Case)" })).toBeNull();
    expect(sameSkuForCatalog(matchAttributes(ONE_TX_BARE), matchAttributes("DJI Mic Mini 2 - 1 TX + 1 RX"))).toBe(true);
  });

  it("keeps the two kits as variants of one family, not one row", () => {
    const two = matchAttributes(TWO_TX);
    const one = matchAttributes(ONE_TX);
    expect(sameFamily(two, one)).toBe(true);
    expect(isVariantOf(two, one)).toBe(true);
  });
});
