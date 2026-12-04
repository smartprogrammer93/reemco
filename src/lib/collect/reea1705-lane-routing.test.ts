/**
 * REEA-1705 — the generator fix for the queue break.
 *
 * The shelf-integrity monitor filed seven lane breaches (REEA-1691..1696/1701)
 * to the hard-coded Fullstack Coder, so Fullstack measured 7 in_progress against
 * a company cap of two while the lane-reliability owner sat at two. Xcite and
 * Amazon.eg were also being measured by the active R1 gate (REEA-1686), so the
 * company paid twice for one read.
 *
 * These tests pin the routing plan the monitor now executes:
 *  - a lane breach is assigned to the Retailer Adapters Engineer, never
 *    Fullstack Coder (even when an env override names Fullstack);
 *  - an open ticket on the same lane is reused, and re-assigned when it sits
 *    with the wrong owner;
 *  - an active R1 gate ticket that names the lane consumes the read and files
 *    nothing;
 *  - a NEW breach is filed `backlog` with a first-class blocker edge;
 *  - `backlog` counts as open, so the dedupe cannot re-file a lane weekly.
 */
import { describe, expect, it } from "vitest";
import {
  ADAPTER_OWNER_AGENT_ID,
  FULLSTACK_CODER_AGENT_ID,
  LANE_TICKET_STATUS,
  findOpenTicketForLane,
  isOpenStatus,
  laneTicketTitle,
  planLaneBreachFiling,
  resolveLaneOwnerAgentId,
  ticketNamesLane,
} from "../../../scripts/lane-surfacing.mjs";
import { deriveLaneSurfacing } from "../../../scripts/lane-surfacing.mjs";

const MONITOR_ISSUE_ID = "6c50d7d0-a049-4411-b3cc-980e814f617b";

/** A served payload shaped like the real `/api/lane-health` answer. */
function servedPayload() {
  const quarantined = [
    { merchant: "Zayoom", rate: 0.1378 },
    { merchant: "Astore", rate: 0.1625 },
    { merchant: "Wibi", rate: 0.182 },
    { merchant: "Blink", rate: 0.2155 },
    { merchant: "Switch", rate: 0.2191 },
    { merchant: "Quadra Stores", rate: 0.2491 },
    { merchant: "Amazon.eg", rate: 0.3286 },
    { merchant: "Xcite", rate: 0.7739, floor: 0.95, required: true },
  ];
  const attempts = 566;
  return {
    generated_at: "2026-12-04T16:41:27.415Z",
    window: {
      start: "2026-11-27",
      end: "2026-12-03",
      days: 7,
      covered_days: ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"],
      missing_days: ["2026-11-27", "2026-11-28", "2026-11-29"],
    },
    basis: { attempt: { partial: true } },
    policy: { success_floor: 0.5, min_attempts: 100, owner: "Fullstack Coder", scored_population: "non_synthetic" },
    quarantined: quarantined.map((q) => ({
      merchant: q.merchant,
      attempts,
      failures: Math.round(attempts * (1 - q.rate)),
      successRate: q.rate,
      owner: "Fullstack Coder",
      recheckAt: "2026-12-11",
      successFloor: q.floor ?? 0.5,
      requiredCoverage: q.required ?? false,
      scoredPopulation: "non_synthetic",
      excludedDays: ["2026-11-30", "2026-12-01"],
    })),
    breaches: [],
    lanes: quarantined.map((q) => ({
      merchant: q.merchant,
      attempts,
      successRate: q.rate,
      successFloor: q.floor ?? 0.5,
      meetsFloor: false,
      quarantined: true,
      requiredCoverage: q.required ?? false,
    })),
    today: { day: "2026-12-04", partial: true, breaches: [] },
  };
}

function tickets() {
  return deriveLaneSurfacing(servedPayload()).tickets;
}

/** The open-ticket list the replay read on 2026-12-04. */
function openTickets() {
  return [
    {
      id: "id-1691",
      identifier: "REEA-1691",
      title: laneTicketTitle("Zayoom", 0.5),
      status: "in_review",
      assigneeAgentId: ADAPTER_OWNER_AGENT_ID,
    },
    {
      id: "id-1692",
      identifier: "REEA-1692",
      title: laneTicketTitle("Astore", 0.5),
      status: "backlog",
      assigneeAgentId: ADAPTER_OWNER_AGENT_ID,
    },
    {
      // The observed mis-route: a lane ticket sitting with Fullstack Coder.
      id: "id-1694",
      identifier: "REEA-1694",
      title: laneTicketTitle("Blink", 0.5),
      status: "backlog",
      assigneeAgentId: FULLSTACK_CODER_AGENT_ID,
    },
    {
      // A manually filed owner ticket (REEA-1407 shape) for a lane with no
      // monitor-prefixed ticket: it still counts as the lane's open ticket.
      id: "id-1701",
      identifier: "REEA-1701",
      title: "Shelf integrity breach — lane Amazon.eg — below its 50% weekly success floor",
      status: "backlog",
      assigneeAgentId: FULLSTACK_CODER_AGENT_ID,
    },
    {
      id: "id-1679",
      identifier: "REEA-1679",
      title: "Shelf integrity breach — lane Xcite — below its 95% weekly success floor",
      status: "in_review",
      assigneeAgentId: FULLSTACK_CODER_AGENT_ID,
    },
  ];
}

/** The active R1 release-gate ticket, exactly as the replay reads it. */
function r1Gate() {
  return {
    id: "id-1686",
    identifier: "REEA-1686",
    title: "R1 lane success below v12 floors: Xcite 69.3%, Next Store 14.8%, Amazon.eg 38.4%",
    description:
      "QA release-gate pass on f7b15572: rolling window reads Xcite 0.69297 vs 0.95 must-carry floor, Next Store 0.14788 vs 0.50, Amazon.eg 0.38400 vs 0.50.",
    status: "in_progress",
    assigneeAgentId: ADAPTER_OWNER_AGENT_ID,
  };
}

describe("REEA-1705 — lane breach routing", () => {
  it("assigns every lane breach to the Retailer Adapters Engineer, never Fullstack", () => {
    const plans = planLaneBreachFiling({
      tickets: tickets(),
      openTickets: openTickets(),
      gateTicket: r1Gate(),
      ownerAgentId: FULLSTACK_CODER_AGENT_ID, // env override naming the old owner
      monitorIssueId: MONITOR_ISSUE_ID,
    });
    expect(plans.length).toBeGreaterThan(0);
    expect(plans.every((p) => p.assigneeAgentId === ADAPTER_OWNER_AGENT_ID)).toBe(true);
    expect(plans.some((p) => p.assigneeAgentId === FULLSTACK_CODER_AGENT_ID)).toBe(false);
    expect(resolveLaneOwnerAgentId(FULLSTACK_CODER_AGENT_ID)).toBe(ADAPTER_OWNER_AGENT_ID);
  });

  it("files a new breach backlog with a first-class blocker, not in_progress", () => {
    const plans = planLaneBreachFiling({
      tickets: tickets(),
      openTickets: [],
      gateTicket: null,
      ownerAgentId: ADAPTER_OWNER_AGENT_ID,
      monitorIssueId: MONITOR_ISSUE_ID,
    });
    const wibi = plans.find((p) => p.merchant === "Wibi")!;
    expect(wibi).toMatchObject({
      action: "file",
      status: "backlog",
      assigneeAgentId: ADAPTER_OWNER_AGENT_ID,
      blockedByIssueIds: [MONITOR_ISSUE_ID],
    });
    expect(wibi.status).toBe(LANE_TICKET_STATUS);
    expect(wibi.status).not.toBe("in_progress");
    expect(wibi.status).not.toBe("todo");
    // One open ticket per lane: no duplicate merchant in the plan.
    expect(new Set(plans.map((p) => p.merchant)).size).toBe(plans.length);
  });

  it("consumes the read when an active R1 gate already names the lane", () => {
    const plans = planLaneBreachFiling({
      tickets: tickets(),
      openTickets: openTickets(),
      gateTicket: r1Gate(),
      ownerAgentId: ADAPTER_OWNER_AGENT_ID,
      monitorIssueId: MONITOR_ISSUE_ID,
    });
    const xcite = plans.find((p) => p.merchant === "Xcite")!;
    const amazon = plans.find((p) => p.merchant === "Amazon.eg")!;
    expect(xcite).toMatchObject({ action: "consume", identifier: "REEA-1686", id: "id-1686" });
    expect(amazon).toMatchObject({ action: "consume", identifier: "REEA-1686", id: "id-1686" });
    // Neither lane files a second ticket.
    expect(plans.filter((p) => p.merchant === "Xcite" && p.action === "file")).toEqual([]);
    expect(plans.filter((p) => p.merchant === "Amazon.eg" && p.action === "file")).toEqual([]);
  });

  it("does not consume a lane when the R1 gate is terminal", () => {
    const gate = { ...r1Gate(), status: "done" };
    const plans = planLaneBreachFiling({
      tickets: tickets(),
      openTickets: [],
      gateTicket: gate,
      ownerAgentId: ADAPTER_OWNER_AGENT_ID,
      monitorIssueId: MONITOR_ISSUE_ID,
    });
    expect(plans.find((p) => p.merchant === "Xcite")!.action).toBe("file");
  });

  it("reuses an open lane ticket and re-assigns it off Fullstack", () => {
    const plans = planLaneBreachFiling({
      tickets: tickets(),
      openTickets: openTickets(),
      gateTicket: r1Gate(),
      ownerAgentId: ADAPTER_OWNER_AGENT_ID,
      monitorIssueId: MONITOR_ISSUE_ID,
    });
    const blink = plans.find((p) => p.merchant === "Blink")!;
    expect(blink).toMatchObject({
      action: "reuse",
      identifier: "REEA-1694",
      reassign: true,
      currentAssigneeAgentId: FULLSTACK_CODER_AGENT_ID,
      assigneeAgentId: ADAPTER_OWNER_AGENT_ID,
    });
    const astore = plans.find((p) => p.merchant === "Astore")!;
    expect(astore).toMatchObject({ action: "reuse", identifier: "REEA-1692", reassign: false });
  });

  it("matches a manually filed lane ticket by the lane named in its title", () => {
    const open = [
      { id: "i1", identifier: "REEA-1407", title: "CRITICAL: Xcite lane fails 1 in 3 fetches", status: "blocked", assigneeAgentId: FULLSTACK_CODER_AGENT_ID },
      { id: "i2", identifier: "REEA-1691", title: laneTicketTitle("Zayoom", 0.5), status: "backlog", assigneeAgentId: ADAPTER_OWNER_AGENT_ID },
    ];
    expect(findOpenTicketForLane(open, "Xcite")?.identifier).toBe("REEA-1407");
    expect(findOpenTicketForLane(open, "Zayoom")?.identifier).toBe("REEA-1691");
    expect(findOpenTicketForLane(open, "Blink")).toBeNull();
  });

  it("counts backlog as open and ignores terminal tickets", () => {
    expect(isOpenStatus("backlog")).toBe(true);
    expect(isOpenStatus("in_review")).toBe(true);
    expect(isOpenStatus("done")).toBe(false);
    expect(isOpenStatus("cancelled")).toBe(false);
    const open = [
      { id: "i1", identifier: "REEA-1", title: laneTicketTitle("Blink", 0.5), status: "done", assigneeAgentId: ADAPTER_OWNER_AGENT_ID },
      { id: "i2", identifier: "REEA-2", title: laneTicketTitle("Blink", 0.5), status: "backlog", assigneeAgentId: ADAPTER_OWNER_AGENT_ID },
    ];
    expect(findOpenTicketForLane(open, "Blink")?.identifier).toBe("REEA-2");
  });

  it("names a lane by word boundary, so a substring is not a lane", () => {
    expect(ticketNamesLane({ title: "R1 lane success below floors: Amazon.eg 38.4%" }, "Amazon.eg")).toBe(true);
    expect(ticketNamesLane({ title: "Blinking UI bug" }, "Blink")).toBe(false);
    expect(ticketNamesLane({ title: "Switch lane 0% success" }, "Switch")).toBe(true);
  });

  it("keeps one open ticket per lane when several tickets name the same lane", () => {
    const open = [
      { id: "a", identifier: "REEA-A", title: laneTicketTitle("Switch", 0.5), status: "backlog", assigneeAgentId: ADAPTER_OWNER_AGENT_ID },
      { id: "b", identifier: "REEA-B", title: "Shelf integrity breach — lane Switch — 0% success in the trailing 24h", status: "todo", assigneeAgentId: ADAPTER_OWNER_AGENT_ID },
    ];
    expect(findOpenTicketForLane(open, "Switch")?.identifier).toBe("REEA-A");
  });
});
