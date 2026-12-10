// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import CollectionPulse, { PulseOfferCascade } from "@/components/CollectionPulse";
import type { CollectJob } from "@/lib/collect/types";

afterEach(cleanup);

const startedAt = "2026-09-05T21:00:00Z";

function runningJob(): CollectJob {
  return {
    jobId: "j1",
    productId: "p1",
    status: "collecting",
    mode: "live",
    startedAt,
    offers: [],
    subtasks: [
      { retailer: "xcite", domain: "xcite.com", status: "done", offersFound: 2 },
      { retailer: "eureka", domain: "eureka.com.kw", status: "collecting", offersFound: 0 },
      { retailer: "sultan-center", domain: "sultan-center.com", status: "pending", offersFound: 0 },
      { retailer: "darbe", domain: "darbe.com", status: "failed", offersFound: 0, error: "blocked" },
    ],
  };
}

describe("CollectionPulse (plan §2.6, REEA-90 C8)", () => {
  it("renders real subtask states — spinner for collecting, failure chip for failed", () => {
    const { container } = render(<CollectionPulse job={runningJob()} elapsedLabel="12s" />);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("50");
    // REEA-1350 — the streaming bar is exposed as a progressbar, so it must
    // have an accessible name (axe aria-progressbar-name, serious).
    expect(screen.getByRole("progressbar").getAttribute("aria-label")).toBe("Checking prices");
    expect(container.querySelector(".rc-chip-rail")).toBeTruthy();
    expect(container.querySelector(".pulse-spinner")).toBeTruthy();
    expect(screen.getByText("Failed")).toBeTruthy();
    expect(screen.queryByText("Timed out")).toBeNull();
    expect(screen.getByText("2 offers")).toBeTruthy();
  });

  it("collapses the bar once settled, keeps the rail's real states, shows the completion caption", () => {
    const done: CollectJob = {
      ...runningJob(),
      status: "complete",
      subtasks: runningJob().subtasks.map((s) =>
        s.status === "collecting" || s.status === "pending"
          ? { ...s, status: "done", offersFound: 1 }
          : s,
      ),
    };
    const { container } = render(<CollectionPulse job={done} />);
    expect(screen.getByText("Prices checked")).toBeTruthy();
    // REEA-101 AC-5: only the progress bar collapses when settled — the chip
    // rail stays mounted with per-retailer arrival states so the synchronous
    // production path still shows which retailer landed what.
    expect(container.querySelector(".pulse-bar-fill")).toBeNull();
    expect(container.querySelector(".rc-chip-rail")).toBeTruthy();
    expect(container.querySelectorAll(".rc-chip.is-done").length).toBe(3);
  });
});

describe("PulseOfferCascade", () => {
  const offers = [
    {
      merchant: "Xcite",
      domain: "xcite.com",
      price: 100,
      currency: "KWD",
      url: "https://xcite.com/p",
      inStock: true,
      collectedAt: startedAt,
      method: "live" as const,
    },
    {
      merchant: "Eureka",
      domain: "eureka.com.kw",
      price: 112.4,
      currency: "KWD",
      url: "https://eureka.com.kw/p",
      inStock: true,
      collectedAt: startedAt,
      method: "cache" as const,
    },
  ];

  it("badges the best offer with a savings pill, shows provenance on every card", () => {
    const { container } = render(<PulseOfferCascade offers={offers} />);
    const badges = screen.getAllByText("Best price");
    expect(badges.length).toBe(1);
    // Savings emphasis (design-v3 §5.3): pill directly after the best price.
    expect(screen.getByText(/^Save /)).toBeTruthy();
    // Provenance chip on EVERY card (§5.5), checked-now vs checked-earlier labeled.
    expect(container.querySelectorAll(".fresh-chip").length).toBe(2);
    expect(container.textContent).toMatch(/checked/);
    expect(container.textContent).toMatch(/checked earlier/);
  });

  it("never invents savings when there is a single offer", () => {
    render(<PulseOfferCascade offers={[offers[0]]} />);
    expect(screen.queryByText(/Save /)).toBeNull();
  });

  it("badges the cheapest local offer on a mixed-currency cascade (REEA-604/1142)", () => {
    // REEA-1142 AC2 — the badge is a LOCAL claim: the KWD offers compete on
    // the same KWD-space ladder (Xcite 429.9 leads Eureka 449.9), while the
    // Saudi Jarir row renders in its labeled cross-market group. The savings
    // pill still reads in KWD-space across the rendered local set.
    const { container } = render(
      <PulseOfferCascade
        offers={[
          { merchant: "Xcite", domain: "xcite.com", price: 429.9, currency: "KWD", url: "https://xcite.example/p", inStock: true, collectedAt: startedAt, method: "live" as const },
          { merchant: "Eureka", domain: "eureka.com", price: 449.9, currency: "KWD", url: "https://eureka.example/p", inStock: true, collectedAt: startedAt, method: "live" as const },
          { merchant: "Jarir", domain: "jarir.com.sa", price: 5199, currency: "SAR", url: "https://jarir.example/p", inStock: true, collectedAt: startedAt, method: "live" as const },
        ]}
      />,
    );
    // REEA-1142 AC2 — the badge is a LOCAL claim: the KWD card owns it, and
    // the cheaper converted SAR card is a labeled cross-market group.
    expect(screen.getAllByText("Best price")).toHaveLength(1);
    const bestCard = Array.from(container.querySelectorAll("article")).find((a) =>
      a.querySelector(".best-flag"),
    );
    expect(bestCard?.textContent).toContain("Xcite");
    expect(container.textContent).toContain("Saudi price");
    expect(container.textContent).toContain("KSA stock");
    // The savings pill reads in KWD-space too — one unit for the whole gap.
    expect(screen.getByText(/^Save /).textContent).toMatch(/^Save (≈)?KD\b/);
  });
});
