/**
 * REEA-1670 — lane surfacing: which lanes require an owner ticket, and what
 * happens to a ticket when its lane clears.
 *
 * The defect this closes: the weekly shelf-integrity monitor
 * (`scripts/reea1329-shelf-integrity-monitor.mjs`) filed only must-carry
 * breaches. A non-must-carry lane below the 0.50 floor stayed in
 * `/api/lane-health.quarantined` with no owner ticket — Next Store (14.8%) and
 * Amazon.eg (38.4%) sat there for a week, and Next Store only got a ticket
 * because the CEO filed one by hand (REEA-1465).
 *
 * The source of truth is the SERVED head's own derivation, never a second
 * re-derivation: `quarantined` is every lane below its floor on the scored
 * rolling-week basis (attempts/failures/floor/owner/re-check), and
 * `today.breaches` carries the fast-feedback zero-success and must-carry rules.
 * `/api/lane-health.breaches` publishes the same set (REEA-1670), so the head
 * and the ticket list cannot drift.
 *
 * Ticket identity: one stable title per (lane, condition), e.g.
 *   Shelf integrity breach — lane Amazon.eg — below its 50% weekly success floor
 * The rate is NOT in the title (it changes every run and would re-file a
 * ticket a day); the measurement rides the body. Dedupe itself belongs to
 * [REEA-1439](/REEA/issues/REEA-1439): this module only guarantees a stable
 * identity so the monitor's existing exact-title reuse keeps working, and the
 * lifecycle planner closes/supersedes tickets whose lane cleared or whose
 * condition was replaced (AC-3: no zombie tickets).
 *
 * Pure functions only: no fetch, no clock, no I/O, so the guardrail test can
 * import it without a browser or a Paperclip run.
 */

/** The monitor's ticket prefix. Titles outside it are not ours to close. */
export const LANE_TICKET_PREFIX = "Shelf integrity breach — lane ";

/** The PM §6.3 default floor (the served head publishes the same number). */
export const LANE_DEFAULT_FLOOR = 0.5;

/** The sample-size guard the served head uses (policy.min_attempts). */
export const LANE_MIN_ATTEMPTS = 100;

/** The scored basis every lane ticket is measured on. */
export const LANE_TICKET_BASIS = "attempt";

function clampFloor(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > 1) return null;
  return n;
}

function pct(value) {
  return `${(value * 100).toFixed(value * 100 >= 10 ? 0 : 1)}%`;
}

/** The stable title for a lane below its floor on the rolling-week basis. */
export function laneTicketTitle(merchant, successFloor) {
  const floor = clampFloor(successFloor) ?? LANE_DEFAULT_FLOOR;
  return `${LANE_TICKET_PREFIX}${merchant} — below its ${pct(floor)} weekly success floor`;
}

/** The stable title for a lane at literal zero in the trailing 24 h. */
export function zeroSuccessTicketTitle(merchant) {
  return `${LANE_TICKET_PREFIX}${merchant} — 0% success in the trailing 24h`;
}

/** The stable title for a must-carry lane below its floor on today's bucket. */
export function todayFloorTicketTitle(merchant, successFloor) {
  const floor = clampFloor(successFloor) ?? LANE_DEFAULT_FLOOR;
  return `${LANE_TICKET_PREFIX}${merchant} — below its ${pct(floor)}% floor today`;
}

/**
 * The merchant a lane ticket names, or null when the title is not a lane
 * ticket (a coverage breach, a depth breach, or a manually filed ticket).
 */
export function laneTicketMerchant(title) {
  if (typeof title !== "string" || !title.startsWith(LANE_TICKET_PREFIX)) return null;
  const rest = title.slice(LANE_TICKET_PREFIX.length);
  const merchant = rest.split(" — ")[0].trim();
  return merchant || null;
}

/**
 * Derive the owner-ticket set from the SERVED `/api/lane-health` payload.
 *
 * Returns `{ tickets, laneStates }`:
 *  - tickets: one descriptor per lane that requires an open owner ticket,
 *    carrying every field AC-1 names (lane, rate, attempts, floor, owner,
 *    re-check date, window; the stamp is added by the caller from the head it
 *    measured).
 *  - laneStates: merchant -> the served row's measurement, so the lifecycle
 *    planner can say whether a lane cleared, lost its evidence, or fell under
 *    the sample guard when it closes a ticket.
 *
 * Rules (must-carry or not — the whole point of REEA-1670):
 *  1. every lane in `quarantined` (below its floor, attempts >= the guard);
 *  2. a lane at literal zero today (zero-success rule, REEA-1447), unless the
 *     lane already carries a weekly ticket;
 *  3. a must-carry lane below its own floor today (REEA-1329), same skip.
 * A non-must-carry lane below 0.50 on TODAY's partial bucket is NOT filed
 * here: today is partial, and the seven complete days are the scored window
 * that owns the floor. The zero-success rule already covers the literal-zero
 * case on the day it happens.
 */
export function deriveLaneSurfacing(laneHealth, opts = {}) {
  const minAttempts = Number(opts.minAttempts) || LANE_MIN_ATTEMPTS;
  const tickets = [];
  const laneStates = new Map();
  const byMerchant = new Map();

  const lanes = Array.isArray(laneHealth?.lanes) ? laneHealth.lanes : [];
  for (const row of lanes) {
    const merchant = String(row?.merchant || "").trim();
    if (!merchant) continue;
    laneStates.set(merchant, {
      merchant,
      attempts: Number(row?.attempts) || 0,
      failures: Number(row?.failures) || 0,
      successRate: Number(row?.successRate) || 0,
      successFloor: clampFloor(row?.successFloor) ?? LANE_DEFAULT_FLOOR,
      meetsFloor: row?.meetsFloor !== false,
      quarantined: Boolean(row?.quarantined),
      requiredCoverage: Boolean(row?.requiredCoverage),
    });
  }

  const quarantined = Array.isArray(laneHealth?.quarantined) ? laneHealth.quarantined : [];
  for (const q of quarantined) {
    const merchant = String(q?.merchant || "").trim();
    const attempts = Math.max(0, Number(q?.attempts) || 0);
    if (!merchant || attempts < minAttempts) continue;
    const floor = clampFloor(q?.successFloor) ?? LANE_DEFAULT_FLOOR;
    const failures = Math.min(Math.max(0, Number(q?.failures) || 0), attempts);
    const successRate = attempts > 0 ? 1 - failures / attempts : 0;
    const requiredCoverage = Boolean(q?.requiredCoverage);
    // REEA-1676/REEA-1677 — the floor is scored on the non-synthetic
    // population with deferred relay runs excluded, and the scored days are
    // only the ones that carry evidence. The ticket must carry the same basis
    // labels as the payload it was read from, or the rate is a claim without a
    // basis (the defect REEA-1670 exists to prevent).
    const coveredDays = Array.isArray(laneHealth?.window?.covered_days)
      ? laneHealth.window.covered_days
      : [];
    const missingDays = Array.isArray(laneHealth?.window?.missing_days)
      ? laneHealth.window.missing_days
      : [];
    const partial = laneHealth?.basis?.attempt?.partial === true || missingDays.length > 0;
    const ticket = {
      merchant,
      title: laneTicketTitle(merchant, floor),
      condition: requiredCoverage
        ? `must-carry lane ${merchant} at ${pct(successRate)} weekly success is below its ${pct(floor)} floor`
        : `lane ${merchant} at ${pct(successRate)} weekly success is below its ${pct(floor)} success floor (must-carry: no)`,
      severity: requiredCoverage ? "critical" : "high",
      lane: {
        merchant,
        attempts,
        failures,
        successRate,
        successFloor: floor,
        owner: String(q?.owner || "Fullstack Coder"),
        recheckAt: q?.recheckAt || null,
        requiredCoverage,
        floorReason: String(q?.floorReason || ""),
        basis: LANE_TICKET_BASIS,
        scoredPopulation: String(q?.scoredPopulation || laneHealth?.policy?.scored_population || "unknown"),
        excludedDays: Array.isArray(q?.excludedDays) ? q.excludedDays : [],
        window: {
          kind: "rolling_7d",
          start: laneHealth?.window?.start || null,
          end: laneHealth?.window?.end || null,
          coveredDays,
          missingDays,
          partial,
          partialReason:
            missingDays.length > 0
              ? `the scored basis covers ${coveredDays.length}/${coveredDays.length + missingDays.length} UTC days; missing ${missingDays.join(", ")}`
              : null,
        },
        today: false,
        zeroSuccess: false,
      },
    };
    tickets.push(ticket);
    byMerchant.set(merchant, ticket);
  }

  const todayBreaches = Array.isArray(laneHealth?.today?.breaches) ? laneHealth.today.breaches : [];
  for (const t of todayBreaches) {
    const merchant = String(t?.merchant || "").trim();
    const attempts = Math.max(0, Number(t?.attempts) || 0);
    if (!merchant || attempts < minAttempts) continue;
    // One lane, one ticket: a lane already carrying its weekly ticket is not
    // filed a second time for the same standing breach.
    if (byMerchant.has(merchant)) continue;
    const failures = Math.min(Math.max(0, Number(t?.failures) || 0), attempts);
    const successRate = attempts > 0 ? 1 - failures / attempts : 0;
    const floor = clampFloor(t?.successFloor ?? t?.success_floor);
    const zeroSuccess = t?.zeroSuccess === true || (attempts > 0 && failures >= attempts);
    const requiredCoverage = Boolean(t?.requiredCoverage ?? !zeroSuccess);
    // A floor-bearing today entry needs a usable floor and a real breach.
    if (!zeroSuccess) {
      // Today is a PARTIAL bucket; only a must-carry lane's own floor owns a
      // ticket here. A non-must-carry lane below 0.50 is judged on the seven
      // complete days (the scored window) and the zero-success rule covers the
      // literal-zero day.
      if (!requiredCoverage) continue;
      if (floor === null) continue;
      if (successRate >= floor) continue;
    }
    const day = String(t?.day || laneHealth?.today?.day || "");
    const ticket = {
      merchant,
      title: zeroSuccess
        ? zeroSuccessTicketTitle(merchant)
        : todayFloorTicketTitle(merchant, floor ?? LANE_DEFAULT_FLOOR),
      condition: zeroSuccess
        ? `lane ${merchant} at 0% success in the trailing 24h (${failures}/${attempts} attempts) — zero-success rule`
        : `must-carry lane ${merchant} below its ${pct(floor ?? LANE_DEFAULT_FLOOR)} floor on today's partial bucket`,
      severity: "critical",
      lane: {
        merchant,
        attempts,
        failures,
        successRate,
        successFloor: floor,
        owner: String(t?.owner || "Fullstack Coder"),
        recheckAt: t?.recheck_at || t?.recheckAt || null,
        requiredCoverage,
        floorReason: String(t?.floorReason || t?.reason || ""),
        basis: LANE_TICKET_BASIS,
        window: { kind: "trailing_24h", day, partial: true },
        today: true,
        zeroSuccess,
      },
    };
    tickets.push(ticket);
    byMerchant.set(merchant, ticket);
  }

  tickets.sort(
    (a, b) => a.lane.successRate - b.lane.successRate || a.merchant.localeCompare(b.merchant),
  );
  return { tickets, laneStates };
}

/**
 * The open monitor ticket for a lane, whatever its condition wording. Used to
 * REUSE one ticket per lane instead of filing a second one when a lane's
 * condition changes (a today-bucket breach becoming a weekly floor breach).
 */
export function findOpenLaneTicket(openTickets, merchant) {
  for (const t of openTickets || []) {
    if (laneTicketMerchant(t?.title) === merchant) return t;
  }
  return null;
}

/**
 * AC-3 — plan the ticket lifecycle. `openTickets` are the monitor's open lane
 * tickets (id, identifier, title); `currentTickets` are the tickets this run
 * requires (with identifiers after filing/dedupe). Returns the tickets to
 * close, each with the reason the board will read:
 *
 *  - cleared            the lane now clears its floor on the served head;
 *  - no_evidence        the lane is no longer in the served window (retired,
 *                       not dispatched, or the store lost the window);
 *  - thin_sample        the lane is in the window but under the sample guard;
 *  - superseded         the same lane's condition changed (e.g. a today
 *                       breach became a weekly floor breach) and the new
 *                       ticket replaces this one.
 *
 * A ticket whose title already equals the canonical title for its lane is the
 * ticket being reused and is never closed. Non-lane titles (coverage, depth)
 * are left alone.
 */
export function planTicketLifecycle(openTickets, currentTickets, laneStates, opts = {}) {
  const minAttempts = Number(opts.minAttempts) || LANE_MIN_ATTEMPTS;
  const currentByMerchant = new Map();
  for (const t of currentTickets || []) {
    if (t?.merchant) currentByMerchant.set(t.merchant, t);
  }
  const closes = [];
  for (const open of openTickets || []) {
    const merchant = laneTicketMerchant(open?.title);
    if (!merchant) continue;
    const current = currentByMerchant.get(merchant);
    if (current) {
      // The REUSED ticket for this lane is never closed, even when its title
      // could not be renamed to the canonical wording (a blocked issue may
      // refuse the PATCH). Identity is the id, not the title.
      if (current.id && open.id && current.id === open.id) continue;
      if (!current.id && current.title === open.title) continue;
      closes.push({
        id: open.id,
        identifier: open.identifier,
        title: open.title,
        merchant,
        reason: "superseded",
        supersededBy: current.identifier,
        detail: `the lane's standing breach is now tracked by ${current.identifier}; this ticket is a duplicate for the same lane`,
      });
      continue;
    }
    const state = laneStates instanceof Map ? laneStates.get(merchant) : laneStates?.[merchant];
    let reason = "no_evidence";
    let detail = "the lane carries no evidence in the served rolling-week window (not dispatched, retired, or the window was lost)";
    if (state) {
      if (state.attempts >= minAttempts && state.meetsFloor) {
        reason = "cleared";
        detail = `the lane now clears its floor: ${pct(state.successRate)} vs ${pct(state.successFloor)} on the served rolling-week basis`;
      } else if (state.attempts < minAttempts) {
        reason = "thin_sample";
        detail = `the lane carries ${state.attempts} attempts in the window, under the ${minAttempts}-attempt guard`;
      }
    }
    closes.push({
      id: open.id,
      identifier: open.identifier,
      title: open.title,
      merchant,
      reason,
      detail,
    });
  }
  return closes;
}

/* ---------------------------------------------------------------------------
 * REEA-1705 — lane-breach ROUTING.
 *
 * The seven lane breaches REEA-1691..1696/1701 were filed to the hard-coded
 * Fullstack Coder, so Fullstack measured 7 in_progress against a cap of two
 * while the lane-reliability owner (Retailer Adapters Engineer) sat at two.
 * Two of those lanes (Xcite, Amazon.eg) were also being measured by the active
 * R1 release gate REEA-1686, so the company paid twice for one read.
 *
 * The rules implemented here, as pure functions the guardrail test pins:
 *   1. every lane breach is assigned to ADAPTER_OWNER_AGENT_ID, never Fullstack;
 *   2. before filing, an open ticket on the same lane is reused (one open
 *      ticket per lane) and re-assigned if it sits with the wrong owner;
 *   3. an active R1 gate ticket that already names the lane consumes the read —
 *      no second ticket is filed for that lane;
 *   4. a NEW breach ticket is created `backlog`, never in_progress, so a filing
 *      run cannot push an owner past the two-slot cap;
 *   5. the dependency is a first-class `blockedByIssueIds` edge set at creation,
 *      not prose in the body.
 * ------------------------------------------------------------------------- */

/** Lane reliability belongs to the Retailer Adapters Engineer. */
export const ADAPTER_OWNER_AGENT_ID = "cb560233-cabe-41a4-8cbf-8e785b6f7586";

/** The former hard-coded owner. A lane breach must never land here. */
export const FULLSTACK_CODER_AGENT_ID = "af5915c4-e15e-4ffa-8dbe-9650025341f0";

/** A new breach ticket is filed here so it cannot consume a working slot. */
export const LANE_TICKET_STATUS = "backlog";

/** The statuses that count as an open ticket. `backlog` is included because a
 *  breach ticket is now filed there; omitting it is how a filing run would
 *  re-file the same lane every week. */
export const OPEN_ISSUE_STATUSES = ["backlog", "todo", "in_progress", "in_review", "blocked"];

/** Resolve the lane owner: never Fullstack, even if an env override names it. */
export function resolveLaneOwnerAgentId(candidate) {
  const id = String(candidate || "").trim();
  if (!id || id === FULLSTACK_CODER_AGENT_ID) return ADAPTER_OWNER_AGENT_ID;
  return id;
}

/** A terminal ticket is not an open ticket. */
export function isOpenStatus(status) {
  return OPEN_ISSUE_STATUSES.includes(String(status || "").trim());
}

function hasLaneToken(text, merchant) {
  const haystack = String(text || "").toLowerCase();
  const needle = String(merchant || "").trim().toLowerCase();
  if (!haystack || !needle) return false;
  const isWord = (c) => /[a-z0-9_]/.test(c);
  let from = 0;
  while (from <= haystack.length - needle.length) {
    const i = haystack.indexOf(needle, from);
    if (i === -1) return false;
    const before = i > 0 ? haystack[i - 1] : "";
    const after = i + needle.length < haystack.length ? haystack[i + needle.length] : "";
    if (!isWord(before) && !isWord(after)) return true;
    from = i + 1;
  }
  return false;
}

/**
 * Does this ticket name the lane? Used for the R1-gate consume rule (title and
 * description) and for the open-ticket dedupe (title only — a body mention is
 * too weak a claim that a ticket is "on" the lane).
 */
export function ticketNamesLane(ticket, merchant, opts = {}) {
  const includeDescription = opts.includeDescription === true;
  if (hasLaneToken(ticket?.title, merchant)) return true;
  if (includeDescription && hasLaneToken(ticket?.description, merchant)) return true;
  return false;
}

/**
 * The open ticket already tracking this lane, if any. Monitor-filed lane
 * tickets are matched by their stable prefix; any other open ticket is matched
 * by the lane name in its title (e.g. REEA-1407 "CRITICAL: Xcite lane fails…").
 * Terminal tickets are ignored.
 */
export function findOpenTicketForLane(openTickets, merchant) {
  const name = String(merchant || "").trim();
  if (!name) return null;
  const open = (openTickets || []).filter((t) => isOpenStatus(t?.status));
  for (const t of open) {
    if (laneTicketMerchant(t?.title) === name) return t;
  }
  for (const t of open) {
    if (ticketNamesLane(t, name)) return t;
  }
  return null;
}

/** An active R1 gate ticket names this lane. */
export function gateConsumesLane(gateTicket, merchant) {
  if (!gateTicket || !isOpenStatus(gateTicket.status)) return false;
  return ticketNamesLane(gateTicket, merchant, { includeDescription: true });
}

/**
 * Plan the filing action for every lane ticket this run requires.
 *
 * Returns one entry per lane:
 *   { merchant, action: "consume" | "reuse" | "file", ticket, ... }
 *
 *  - consume: the active R1 gate already measures the lane. Post the
 *    measurement on the gate and file nothing; a monitor ticket for the lane is
 *    superseded by the gate in the lifecycle.
 *  - reuse: an open ticket already tracks the lane. Re-assign it to the owner
 *    when it sits with someone else (the observed Fullstack mis-route).
 *  - file: no open ticket. Create it `backlog`, assigned to the owner, with the
 *    monitor as a first-class blocker.
 */
export function planLaneBreachFiling(opts = {}) {
  const tickets = Array.isArray(opts.tickets) ? opts.tickets : [];
  const openTickets = Array.isArray(opts.openTickets) ? opts.openTickets : [];
  const gateTicket = opts.gateTicket || null;
  const ownerAgentId = resolveLaneOwnerAgentId(opts.ownerAgentId);
  const monitorIssueId = String(opts.monitorIssueId || "").trim();
  const plans = [];
  const seen = new Set();
  for (const t of tickets) {
    const merchant = String(t?.merchant || "").trim();
    if (!merchant || seen.has(merchant)) continue;
    seen.add(merchant);
    if (gateConsumesLane(gateTicket, merchant)) {
      plans.push({
        merchant,
        action: "consume",
        ticket: t,
        identifier: gateTicket.identifier,
        id: gateTicket.id,
        assigneeAgentId: resolveLaneOwnerAgentId(gateTicket.assigneeAgentId),
        currentAssigneeAgentId: gateTicket.assigneeAgentId || null,
        reassign: resolveLaneOwnerAgentId(gateTicket.assigneeAgentId) !== gateTicket.assigneeAgentId,
        status: gateTicket.status,
        reason: `active R1 gate ${gateTicket.identifier} already measures this lane; the breach consumes that read`,
      });
      continue;
    }
    const existing = findOpenTicketForLane(openTickets, merchant);
    if (existing) {
      plans.push({
        merchant,
        action: "reuse",
        ticket: t,
        identifier: existing.identifier,
        id: existing.id,
        title: existing.title,
        assigneeAgentId: ownerAgentId,
        currentAssigneeAgentId: existing.assigneeAgentId || null,
        reassign: String(existing.assigneeAgentId || "") !== ownerAgentId,
        status: existing.status,
        reason: "an open ticket already tracks this lane (one open ticket per lane)",
      });
      continue;
    }
    plans.push({
      merchant,
      action: "file",
      ticket: t,
      assigneeAgentId: ownerAgentId,
      status: LANE_TICKET_STATUS,
      blockedByIssueIds: monitorIssueId ? [monitorIssueId] : [],
      reason: "no open ticket tracks this lane; file it backlog under the lane owner",
    });
  }
  return plans;
}
