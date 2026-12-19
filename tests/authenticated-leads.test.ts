import { describe, expect, it } from "vitest";
import {
  authenticatedLeadStatusLabel,
  authenticatedLeadsState,
  parseAuthenticatedLeads,
} from "../src/domain/authenticated-leads";
import { createDemoLeads } from "../src/domain/seed";

function bodyWith(leads: unknown) {
  return { ok: true, leads };
}

describe("authenticated leads parsing", () => {
  it("accepts a well formed payload and sorts waiting leads by deadline", () => {
    const demo = createDemoLeads();
    const parsed = parseAuthenticatedLeads(bodyWith([...demo].reverse()));
    expect(parsed).not.toBeNull();
    const waiting = (parsed ?? []).filter((lead) => lead.status === "awaiting_response");
    const deadlines = waiting.map((lead) => lead.deadlineAt);
    expect(deadlines).toEqual([...deadlines].sort((a, b) => a - b));
  });

  it("accepts an empty list as an honest empty state", () => {
    expect(parseAuthenticatedLeads(bodyWith([]))).toEqual([]);
    expect(authenticatedLeadsState(200, bodyWith([]), null)).toEqual({
      kind: "ready",
      leads: [],
    });
  });

  it("rejects malformed payloads instead of rendering partial data", () => {
    const [first] = createDemoLeads();
    expect(parseAuthenticatedLeads(null)).toBeNull();
    expect(parseAuthenticatedLeads({ ok: false, leads: [] })).toBeNull();
    expect(parseAuthenticatedLeads(bodyWith([{ ...first, status: "unknown" }]))).toBeNull();
    expect(parseAuthenticatedLeads(bodyWith([{ ...first, agencyId: "" }]))).toBeNull();
    expect(parseAuthenticatedLeads(bodyWith([{ ...first, receivedAt: "now" }]))).toBeNull();
    expect(parseAuthenticatedLeads(bodyWith([{ ...first, alertedAt: "soon" }]))).toBeNull();
    expect(parseAuthenticatedLeads(bodyWith([{ ...first, demo: "yes" }]))).toBeNull();
  });

  it("maps HTTP failures to honest states, never demo fallback", () => {
    expect(authenticatedLeadsState(401, null, "unauthenticated").kind).toBe("signed_out");
    expect(authenticatedLeadsState(503, null, "auth_not_configured").kind).toBe(
      "not_configured",
    );
    expect(authenticatedLeadsState(403, null, "forbidden").kind).toBe("forbidden");
    expect(authenticatedLeadsState(500, null, null).kind).toBe("error");
    expect(authenticatedLeadsState(200, { ok: true, leads: "nope" }, null).kind).toBe("error");
  });

  it("labels waiting and breached leads against the deadline", () => {
    const waiting = createDemoLeads().find((lead) => lead.status === "awaiting_response");
    expect(waiting).toBeDefined();
    if (!waiting) return;
    expect(authenticatedLeadStatusLabel(waiting, waiting.deadlineAt - 1)).toBe("Waiting");
    expect(authenticatedLeadStatusLabel(waiting, waiting.deadlineAt)).toBe("Breached");
  });
});
