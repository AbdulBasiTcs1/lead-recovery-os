import { describe, expect, it } from "vitest";
import { parseAuthenticatedLeads } from "../src/domain/authenticated-leads";
import {
  applyCreatedRule,
  intakeRuleSnapshot,
  type AgencyRecoveryRule,
} from "../src/domain/recovery-rules";
import { runEscalationSweep } from "../src/server/escalation-job";
import { InMemoryLeadRepository } from "../src/server/lead-repository";
import { handleCreateLead } from "../src/server/leads-api";
import { InMemoryNotificationOutbox } from "../src/server/notifications";
import { InMemoryRuleRepository } from "../src/server/rule-repository";
import { createSessionToken, SESSION_COOKIE_NAME } from "../src/server/session";
import { handleLeadWebhook } from "../src/server/webhook-service";

const SECRET = "test-session-secret-with-enough-length-123456";
const NOW_SECONDS = 1_800_000_000;
const NOW_MS = NOW_SECONDS * 1000;

function makeRule(partial: Partial<AgencyRecoveryRule> = {}): AgencyRecoveryRule {
  return {
    id: "rule-1",
    agencyId: "agency-a",
    name: "Two minute standard",
    slaMinutes: 2,
    alertBeforeMinutes: 1,
    escalationTarget: "Duty Manager",
    maxRecoveryAttempts: 4,
    quietHoursStart: null,
    quietHoursEnd: null,
    isDefault: true,
    createdAt: NOW_MS,
    ...partial,
  };
}

function operatorCookie(agencyId = "agency-a") {
  const token = createSessionToken(
    { userId: "user-1", agencyId, role: "operator", clientIds: [] },
    SECRET,
    NOW_SECONDS,
  );
  return `${SESSION_COOKIE_NAME}=${token}`;
}

const MANUAL = {
  clientName: "Bright Dental",
  leadName: "Emma W.",
  enquiry: "Teeth whitening",
  owner: "Sara Khan",
  escalationTarget: "Practice Manager",
  slaMinutes: 5,
};

describe("default recovery rule", () => {
  it("keeps one default per agency and never touches other agencies", async () => {
    const rules = new InMemoryRuleRepository();
    await rules.create(makeRule({ id: "a-1" }));
    await rules.create(makeRule({ id: "b-1", agencyId: "agency-b", name: "Agency B rule" }));
    await rules.create(makeRule({ id: "a-2", name: "New standard", slaMinutes: 10 }));

    expect((await rules.getDefault("agency-a"))?.id).toBe("a-2");
    expect((await rules.getDefault("agency-b"))?.id).toBe("b-1");
    const agencyA = await rules.list("agency-a");
    expect(agencyA.filter((rule) => rule.isDefault)).toHaveLength(1);
    expect(await rules.getDefault("agency-c")).toBeNull();

    // Deleting the default leaves no default rather than guessing one.
    await rules.delete("agency-a", "a-2");
    expect(await rules.getDefault("agency-a")).toBeNull();
  });

  it("demotes the previous default in client state", () => {
    const first = makeRule({ id: "a-1" });
    const second = makeRule({ id: "a-2", name: "New standard" });
    const merged = applyCreatedRule([first], second);
    expect(merged.filter((rule) => rule.isDefault).map((rule) => rule.id)).toEqual(["a-2"]);
  });

  it("snapshot falls back to intake values without a default rule", () => {
    expect(
      intakeRuleSnapshot(null, { slaMinutes: 5, escalationTarget: "Practice Manager" }),
    ).toEqual({
      recoveryRuleName: null,
      slaMinutes: 5,
      escalationTarget: "Practice Manager",
      alertBeforeMinutes: 3,
      maxRecoveryAttempts: null,
    });
  });
});

describe("rule applied at intake", () => {
  it("manual lead snapshots the default rule over form values", async () => {
    const leads = new InMemoryLeadRepository();
    const rules = new InMemoryRuleRepository();
    await rules.create(makeRule());
    const result = await handleCreateLead(leads, {
      body: MANUAL,
      cookieHeader: operatorCookie(),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
      nowMs: NOW_MS,
      createId: () => "lead-rule-1",
      rules,
    });
    expect(result.status).toBe(201);
    if (!result.body.ok) throw new Error("expected ok");
    expect(result.body.lead).toMatchObject({
      recoveryRuleName: "Two minute standard",
      alertBeforeMinutes: 1,
      maxRecoveryAttempts: 4,
      escalationTarget: "Duty Manager",
      deadlineAt: NOW_MS + 2 * 60_000,
      alertedAt: null,
    });
  });

  it("manual lead without a default rule keeps form values", async () => {
    const leads = new InMemoryLeadRepository();
    const rules = new InMemoryRuleRepository();
    await rules.create(makeRule({ isDefault: false }));
    const result = await handleCreateLead(leads, {
      body: MANUAL,
      cookieHeader: operatorCookie(),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
      nowMs: NOW_MS,
      createId: () => "lead-rule-2",
      rules,
    });
    expect(result.status).toBe(201);
    if (!result.body.ok) throw new Error("expected ok");
    expect(result.body.lead).toMatchObject({
      recoveryRuleName: null,
      alertBeforeMinutes: 3,
      maxRecoveryAttempts: null,
      escalationTarget: "Practice Manager",
      deadlineAt: NOW_MS + 5 * 60_000,
    });
  });

  it("webhook lead snapshots the default rule for its resolved agency only", async () => {
    const leads = new InMemoryLeadRepository();
    const rules = new InMemoryRuleRepository();
    await rules.create(makeRule({ agencyId: "agency-b", name: "Other agency rule" }));
    await rules.create(makeRule());
    const result = await handleLeadWebhook(leads, {
      body: {
        clientName: "Bright Dental",
        leadName: "Emma W.",
        enquiry: "Teeth whitening",
        source: "website_form",
        owner: "Sara Khan",
        escalationTarget: "Practice Manager",
        slaMinutes: 5,
      },
      apiKey: null,
      idempotencyKey: "rule-webhook-1",
      agencyId: "agency-a",
      now: NOW_MS,
      createId: () => "lead-rule-3",
      rules,
    });
    expect(result.status).toBe(201);
    expect(result.body).toMatchObject({
      lead: {
        recoveryRuleName: "Two minute standard",
        escalationTarget: "Duty Manager",
        deadlineAt: NOW_MS + 2 * 60_000,
        alertedAt: null,
      },
    });
  });

  it("fails closed when the rule lookup fails", async () => {
    const leads = new InMemoryLeadRepository();
    const brokenRules = {
      list: async () => [],
      getDefault: async () => {
        throw new Error("store unavailable");
      },
      create: async () => null,
      delete: async () => null,
    };
    const result = await handleCreateLead(leads, {
      body: MANUAL,
      cookieHeader: operatorCookie(),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
      nowMs: NOW_MS,
      rules: brokenRules,
    });
    expect(result.status).toBe(503);
    expect(await leads.list("agency-a")).toHaveLength(0);
  });
});

describe("snapshot alert window in the sweep", () => {
  async function leadWithAlertWindow(alertBeforeMinutes: number) {
    const leads = new InMemoryLeadRepository();
    const rules = new InMemoryRuleRepository();
    await rules.create(
      makeRule({ slaMinutes: 10, alertBeforeMinutes, name: `Alert ${alertBeforeMinutes}` }),
    );
    const created = await handleCreateLead(leads, {
      body: MANUAL,
      cookieHeader: operatorCookie(),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
      nowMs: NOW_MS,
      createId: () => "lead-alert",
      rules,
    });
    if (!created.body.ok) throw new Error("expected ok");
    return leads;
  }

  it("alerts inside the snapshot window, not the product default", async () => {
    // Rule window is 1 minute. At 2 minutes before the deadline the
    // old fixed 3 minute window would have alerted; the snapshot
    // must not.
    const leads = await leadWithAlertWindow(1);
    const outbox = new InMemoryNotificationOutbox();
    const early = await runEscalationSweep(leads, outbox, "agency-a", NOW_MS + 8 * 60_000);
    expect(early.alertedLeadIds).toEqual([]);
    const due = await runEscalationSweep(leads, outbox, "agency-a", NOW_MS + 9 * 60_000);
    expect(due.alertedLeadIds).toEqual(["lead-alert"]);
    expect(due.notifications[0]).toMatchObject({ kind: "owner_alert", status: "queued" });
  });

  it("never early alerts when the rule window is 0", async () => {
    const leads = await leadWithAlertWindow(0);
    const outbox = new InMemoryNotificationOutbox();
    const result = await runEscalationSweep(leads, outbox, "agency-a", NOW_MS + 9 * 60_000);
    expect(result.alertedLeadIds).toEqual([]);
    expect(result.escalatedLeadIds).toEqual([]);
  });
});

describe("authenticated leads parser snapshot", () => {
  it("rejects a malformed rule snapshot", async () => {
    const leads = new InMemoryLeadRepository();
    const rules = new InMemoryRuleRepository();
    await rules.create(makeRule());
    const created = await handleCreateLead(leads, {
      body: MANUAL,
      cookieHeader: operatorCookie(),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
      nowMs: NOW_MS,
      rules,
    });
    if (!created.body.ok) throw new Error("expected ok");
    const lead = created.body.lead;
    expect(parseAuthenticatedLeads({ ok: true, leads: [lead] })).toHaveLength(1);
    expect(
      parseAuthenticatedLeads({ ok: true, leads: [{ ...lead, alertBeforeMinutes: -1 }] }),
    ).toBeNull();
    expect(
      parseAuthenticatedLeads({ ok: true, leads: [{ ...lead, maxRecoveryAttempts: 99 }] }),
    ).toBeNull();
    expect(
      parseAuthenticatedLeads({ ok: true, leads: [{ ...lead, recoveryRuleName: 42 }] }),
    ).toBeNull();
  });
});
