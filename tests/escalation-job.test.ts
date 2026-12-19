import { describe, expect, it } from "vitest";
import type { Lead } from "../src/domain/types";
import { runEscalationSweep } from "../src/server/escalation-job";
import { InMemoryLeadRepository } from "../src/server/lead-repository";
import { InMemoryNotificationOutbox } from "../src/server/notifications";

const NOW = 10_000_000;

function makeLead(partial: Partial<Lead>): Lead {
  return {
    id: "lead-1",
    agencyId: "agency-a",
    clientId: "client-bright-dental",
    clientName: "Bright Dental",
    leadName: "Emma W.",
    enquiry: "Teeth whitening",
    source: "website_form",
    sourceLabel: "Website form",
    channelLabel: "Email",
    owner: "Sara Khan",
    escalationTarget: "Practice Manager",
    status: "awaiting_response",
    receivedAt: NOW - 10 * 60_000,
    deadlineAt: NOW - 5 * 60_000,
    alertedAt: NOW - 9 * 60_000,
    escalatedAt: null,
    recoverySentAt: null,
    respondedAt: null,
    bookedAt: null,
    sequenceStep: 0,
    recoveryRuleName: null,
    alertBeforeMinutes: 3,
    maxRecoveryAttempts: null,
    messageDraft: "Hello Emma.",
    demo: false,
    ...partial,
  };
}

describe("escalation sweep", () => {
  it("escalates breached leads once and queues an honest notification", async () => {
    const repository = new InMemoryLeadRepository();
    const outbox = new InMemoryNotificationOutbox();
    await repository.create(makeLead({}), "key-1");

    const first = await runEscalationSweep(repository, outbox, "agency-a", NOW);
    expect(first.escalatedLeadIds).toEqual(["lead-1"]);
    expect(first.notifications).toHaveLength(1);
    expect(first.notifications[0]).toMatchObject({
      kind: "escalation_alert",
      recipient: "Practice Manager",
      status: "queued",
    });
    expect(first.auditEvents.map((event) => event.type)).toEqual(["escalated"]);

    const second = await runEscalationSweep(repository, outbox, "agency-a", NOW + 60_000);
    expect(second.escalatedLeadIds).toEqual([]);
    expect(second.notifications).toEqual([]);
    await expect(outbox.list("agency-a")).resolves.toHaveLength(1);
  });

  it("alerts the owner inside the at risk window", async () => {
    const repository = new InMemoryLeadRepository();
    const outbox = new InMemoryNotificationOutbox();
    await repository.create(
      makeLead({ deadlineAt: NOW + 2 * 60_000, alertedAt: null }),
      "key-2",
    );

    const result = await runEscalationSweep(repository, outbox, "agency-a", NOW);
    expect(result.alertedLeadIds).toEqual(["lead-1"]);
    expect(result.escalatedLeadIds).toEqual([]);
    expect(result.notifications[0]).toMatchObject({ kind: "owner_alert", recipient: "Sara Khan" });
  });

  it("never touches terminal leads or other agencies", async () => {
    const repository = new InMemoryLeadRepository();
    const outbox = new InMemoryNotificationOutbox();
    await repository.create(makeLead({ id: "booked", status: "booked", bookedAt: NOW }), "key-3");
    await repository.create(makeLead({ id: "opted", status: "opted_out" }), "key-4");
    await repository.create(makeLead({ id: "other", agencyId: "agency-b" }), "key-5");

    const result = await runEscalationSweep(repository, outbox, "agency-a", NOW);
    expect(result.scanned).toBe(2);
    expect(result.escalatedLeadIds).toEqual([]);
    await expect(outbox.list("agency-a")).resolves.toHaveLength(0);
    await expect(repository.getById("agency-b", "other")).resolves.toMatchObject({
      escalatedAt: null,
    });
  });
});
