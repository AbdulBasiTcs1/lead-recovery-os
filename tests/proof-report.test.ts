import { describe, expect, it } from "vitest";
import {
  buildProofReport,
  proofMedianLabel,
  proofPercentLabel,
} from "../src/domain/proof-report";
import type { Lead } from "../src/domain/types";

const NOW = 1_700_000_000_000;
const MINUTE = 60_000;

function lead(overrides: Partial<Lead>): Lead {
  return {
    id: "lead-1",
    agencyId: "agency-1",
    clientId: "client-1",
    clientName: "Bright Dental",
    leadName: "Emma W.",
    enquiry: "Teeth whitening",
    source: "manual_entry",
    sourceLabel: "Manual entry",
    channelLabel: "Manual",
    owner: "Sara Khan",
    escalationTarget: "Practice Manager",
    status: "awaiting_response",
    receivedAt: NOW - 10 * MINUTE,
    deadlineAt: NOW - 5 * MINUTE,
    alertedAt: null,
    escalatedAt: null,
    recoverySentAt: null,
    respondedAt: null,
    bookedAt: null,
    sequenceStep: 0,
    recoveryRuleName: null,
    alertBeforeMinutes: 3,
    maxRecoveryAttempts: null,
    messageDraft: "",
    demo: false,
    ...overrides,
  };
}

describe("live proof report", () => {
  it("tallies only the leads it is given, with honest empty percentages", () => {
    const report = buildProofReport([], NOW);
    expect(report.total).toBe(0);
    expect(report.withinTargetPercent).toBeNull();
    expect(report.bookedPercent).toBeNull();
    expect(report.medianResponseSeconds).toBeNull();
    expect(report.clients).toEqual([]);
    expect(proofPercentLabel(null)).toBe("No data yet");
    expect(proofMedianLabel(null)).toBe("No responses yet");
  });

  it("counts waiting, breached, escalated, replied, booked and lost", () => {
    const leads = [
      lead({ id: "breached", escalatedAt: NOW - MINUTE }),
      lead({
        id: "waiting",
        clientName: "North Roofing",
        receivedAt: NOW - MINUTE,
        deadlineAt: NOW + 4 * MINUTE,
      }),
      lead({
        id: "replied-fast",
        status: "replied",
        respondedAt: NOW - 8 * MINUTE,
      }),
      lead({
        id: "booked-late",
        clientName: "North Roofing",
        status: "booked",
        respondedAt: NOW - 2 * MINUTE,
        bookedAt: NOW - MINUTE,
      }),
      lead({ id: "lost", status: "lost" }),
      lead({ id: "opted-out", status: "opted_out" }),
    ];
    const report = buildProofReport(leads, NOW);
    expect(report.total).toBe(6);
    expect(report.waiting).toBe(2);
    expect(report.breachedNow).toBe(1);
    expect(report.escalated).toBe(1);
    expect(report.replied).toBe(1);
    expect(report.booked).toBe(1);
    expect(report.lost).toBe(1);
    expect(report.optedOut).toBe(1);
    // Breached waiting lead plus the late booked response missed the deadline.
    expect(report.missedDeadline).toBe(2);
    expect(report.responded).toBe(2);
    expect(report.respondedWithinTarget).toBe(1);
    expect(report.withinTargetPercent).toBe(50);
    expect(report.bookedPercent).toBe(16.7);
    // Responses took 2 minutes and 8 minutes, median 5 minutes.
    expect(report.medianResponseSeconds).toBe(300);
    expect(proofMedianLabel(report.medianResponseSeconds)).toBe("5m 00s");
    expect(proofPercentLabel(report.withinTargetPercent)).toBe("50.0%");
  });

  it("groups by client, worst breach first, with per client medians", () => {
    const leads = [
      lead({ id: "a", clientName: "Bright Dental" }),
      lead({
        id: "b",
        clientName: "Bright Dental",
        status: "replied",
        respondedAt: NOW - 9 * MINUTE,
      }),
      lead({
        id: "c",
        clientName: "Harbor Legal",
        receivedAt: NOW - MINUTE,
        deadlineAt: NOW + 4 * MINUTE,
      }),
    ];
    const report = buildProofReport(leads, NOW);
    expect(report.clients.map((row) => row.clientName)).toEqual([
      "Bright Dental",
      "Harbor Legal",
    ]);
    expect(report.clients[0]).toMatchObject({
      total: 2,
      waiting: 1,
      breachedNow: 1,
      replied: 1,
      medianResponseSeconds: 60,
    });
    expect(report.clients[1]?.medianResponseSeconds).toBeNull();
  });

  it("does not call a lead that closed before its deadline a miss", () => {
    const report = buildProofReport(
      [
        lead({
          id: "lost-early",
          status: "lost",
          receivedAt: NOW - MINUTE,
          deadlineAt: NOW + 4 * MINUTE,
        }),
      ],
      NOW,
    );
    expect(report.missedDeadline).toBe(0);
    expect(report.breachedNow).toBe(0);
  });
});
