import { describe, expect, it } from "vitest";
import { auditTimelineForLead } from "../src/domain/audit";
import { canTransitionLead, transitionLead } from "../src/domain/recovery";
import { createDemoLeads, DEMO_NOW } from "../src/domain/seed";
import { roleCan, summarizeClients } from "../src/domain/workspace";

describe("workspace summaries", () => {
  it("summarizes demo clients with live counts", () => {
    const clients = summarizeClients(createDemoLeads(), DEMO_NOW);
    const names = clients.map((client) => client.clientName);
    expect(names).toContain("Bright Dental");
    expect(names).toContain("North Roofing");
    const roofing = clients.find((client) => client.clientName === "North Roofing");
    expect(roofing?.breached).toBe(1);
    expect(roofing?.waiting).toBe(1);
    const dental = clients.find((client) => client.clientName === "Bright Dental");
    expect(dental?.atRisk).toBe(1);
    expect(dental?.medianResponseSeconds).not.toBeNull();
  });

  it("enforces role permissions", () => {
    expect(roleCan("agency_admin", "rules:write")).toBe(true);
    expect(roleCan("operator", "rules:write")).toBe(false);
    expect(roleCan("operator", "leads:write")).toBe(true);
    expect(roleCan("client_viewer", "leads:read")).toBe(false);
    expect(roleCan("client_viewer", "proof:read")).toBe(true);
  });
});

describe("audit timeline", () => {
  it("orders events and includes breach and escalation", () => {
    const lead = createDemoLeads().find((item) => item.id === "demo-north-roofing");
    if (!lead) throw new Error("seed lead missing");
    const events = auditTimelineForLead(lead, DEMO_NOW);
    expect(events.map((event) => event.type)).toEqual([
      "lead_captured",
      "owner_alerted",
      "deadline_breached",
      "escalated",
    ]);
    const times = events.map((event) => event.at);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });

  it("records booking as the final event", () => {
    const lead = createDemoLeads().find((item) => item.id === "demo-glow-med-spa");
    if (!lead) throw new Error("seed lead missing");
    const events = auditTimelineForLead(lead, DEMO_NOW);
    expect(events.at(-1)?.type).toBe("lead_booked");
  });
});

describe("lead transitions", () => {
  it("allows forward transitions and blocks terminal exits", () => {
    expect(canTransitionLead("awaiting_response", "booked")).toBe(true);
    expect(canTransitionLead("replied", "booked")).toBe(true);
    expect(canTransitionLead("booked", "lost")).toBe(false);
    expect(canTransitionLead("opted_out", "replied")).toBe(false);
    expect(canTransitionLead("awaiting_response", "awaiting_response")).toBe(false);
  });

  it("leaves a booked lead unchanged when marked lost", () => {
    const lead = createDemoLeads().find((item) => item.id === "demo-glow-med-spa");
    if (!lead) throw new Error("seed lead missing");
    expect(transitionLead(lead, "lost", DEMO_NOW)).toBe(lead);
  });
});
