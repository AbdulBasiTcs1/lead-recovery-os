import { describe, expect, it } from "vitest";
import {
  approveRecoveryMessage,
  computeRecoveryMetrics,
  escalationDecision,
  formatCountdown,
  getSlaStatus,
  shouldEscalate,
  shouldStopSequence,
  transitionLead,
} from "../src/domain/recovery";
import { createDemoLeads, DEMO_NOW, isQueueLead } from "../src/domain/seed";
import type { Lead } from "../src/domain/types";

const baseLead: Lead = {
  id: "lead-1",
  agencyId: "demo-agency",
  clientId: "client-bright-dental",
  clientName: "Bright Dental",
  leadName: "Emma W.",
  enquiry: "Teeth whitening",
  source: "website_form",
  sourceLabel: "Website form",
  channelLabel: "SMS + Email",
  owner: "Sara Khan",
  escalationTarget: "Practice Manager",
  status: "awaiting_response",
  receivedAt: DEMO_NOW,
  deadlineAt: DEMO_NOW + 5 * 60_000,
  alertedAt: DEMO_NOW + 30_000,
  escalatedAt: null,
  recoverySentAt: null,
  respondedAt: null,
  bookedAt: null,
  sequenceStep: 0,
  recoveryRuleName: null,
  alertBeforeMinutes: 3,
  maxRecoveryAttempts: null,
  messageDraft: "Hello Emma.",
  demo: true,
};

describe("SLA status", () => {
  it("classifies on track, at risk, breached and stopped leads", () => {
    expect(getSlaStatus(baseLead, DEMO_NOW)).toBe("on_track");
    expect(getSlaStatus(baseLead, DEMO_NOW + 3 * 60_000)).toBe("at_risk");
    expect(getSlaStatus(baseLead, DEMO_NOW + 5 * 60_000)).toBe("breached");
    expect(getSlaStatus({ ...baseLead, status: "replied" }, DEMO_NOW + 10 * 60_000)).toBe("stopped");
  });

  it("formats countdowns without ambiguity", () => {
    expect(formatCountdown(131)).toBe("2m 11s");
    expect(formatCountdown(-65)).toBe("1m 05s over");
  });
});

describe("escalation and sequence rules", () => {
  it("escalates only after breach and only once", () => {
    expect(shouldEscalate(baseLead, DEMO_NOW + 4 * 60_000)).toBe(false);
    expect(shouldEscalate(baseLead, DEMO_NOW + 5 * 60_000)).toBe(true);
    expect(escalationDecision(baseLead, DEMO_NOW + 5 * 60_000)).toEqual({
      escalate: true,
      target: "Practice Manager",
      reason: "Response deadline breached without a reply.",
    });
    expect(shouldEscalate({ ...baseLead, escalatedAt: DEMO_NOW }, DEMO_NOW + 6 * 60_000)).toBe(false);
  });

  it("stops sequences for every terminal outcome", () => {
    for (const status of ["replied", "booked", "lost", "opted_out"] as const) {
      expect(shouldStopSequence({ ...baseLead, status })).toBe(true);
      expect(approveRecoveryMessage({ ...baseLead, status }, DEMO_NOW).recoverySentAt).toBeNull();
    }
  });

  it("records recovery approval and booking transitions", () => {
    const recovered = approveRecoveryMessage(baseLead, DEMO_NOW + 60_000);
    expect(recovered.recoverySentAt).toBe(DEMO_NOW + 60_000);
    expect(recovered.sequenceStep).toBe(1);

    const booked = transitionLead(recovered, "booked", DEMO_NOW + 120_000);
    expect(booked.status).toBe("booked");
    expect(booked.respondedAt).toBe(DEMO_NOW + 120_000);
    expect(booked.bookedAt).toBe(DEMO_NOW + 120_000);
  });
});

describe("recovery metrics", () => {
  it("computes demo proof metrics from labelled sample data", () => {
    const leads = createDemoLeads();
    const metrics = computeRecoveryMetrics(leads, DEMO_NOW);
    expect(leads.filter(isQueueLead)).toHaveLength(4);
    expect(metrics.atRisk).toBe(1);
    expect(metrics.breached).toBe(1);
    expect(metrics.recovered).toBe(18);
    expect(metrics.booked).toBe(11);
    expect(metrics.medianResponseSeconds).toBe(252);
  });
});
