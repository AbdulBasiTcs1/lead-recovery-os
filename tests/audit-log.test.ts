import { describe, expect, it } from "vitest";
import {
  auditActionLabel,
  parseAuditEventsBody,
  type AgencyAuditEvent,
} from "../src/domain/audit-log";
import type { Lead } from "../src/domain/types";
import { roleCan } from "../src/domain/workspace";
import { handleListAuditEvents } from "../src/server/audit-api";
import {
  InMemoryAuditRepository,
  recordAuditEvent,
  type AuditRepository,
} from "../src/server/audit-repository";
import { InMemoryClientRepository } from "../src/server/client-repository";
import { handleCreateClient } from "../src/server/clients-api";
import { runEscalationSweep } from "../src/server/escalation-job";
import { InMemoryLeadRepository } from "../src/server/lead-repository";
import { InMemoryLeadSourceRepository } from "../src/server/lead-source-repository";
import {
  handleCreateLeadSource,
  handleRevokeLeadSource,
} from "../src/server/lead-sources-api";
import { handleCreateLead, handleUpdateLeadStatus } from "../src/server/leads-api";
import { InMemoryNotificationOutbox } from "../src/server/notifications";
import { InMemoryRuleRepository } from "../src/server/rule-repository";
import { handleCreateRule, handleDeleteRule } from "../src/server/rules-api";
import { createSessionToken, SESSION_COOKIE_NAME } from "../src/server/session";
import { InMemoryTemplateRepository } from "../src/server/template-repository";
import { handleCreateTemplate, handleDeleteTemplate } from "../src/server/templates-api";
import { handleLeadWebhook } from "../src/server/webhook-service";

const SECRET = "test-session-secret-with-enough-length-123456";
const NOW_SECONDS = 1_800_000_000;
const NOW_MS = NOW_SECONDS * 1000;

function cookieFor(
  role: "agency_admin" | "operator" | "client_viewer",
  agencyId = "agency-a",
  userId = "user-1",
) {
  const token = createSessionToken(
    {
      userId,
      agencyId,
      role,
      clientIds: role === "client_viewer" ? ["client-bright-dental"] : [],
    },
    SECRET,
    NOW_SECONDS,
  );
  return `${SESSION_COOKIE_NAME}=${token}`;
}

function listAudit(
  audit: InMemoryAuditRepository,
  overrides: Partial<Parameters<typeof handleListAuditEvents>[1]> = {},
) {
  return handleListAuditEvents(audit, {
    cookieHeader: cookieFor("agency_admin"),
    sessionSecret: SECRET,
    nowSeconds: NOW_SECONDS + 60,
    ...overrides,
  });
}

async function seedEvent(
  audit: InMemoryAuditRepository,
  partial: Partial<AgencyAuditEvent>,
) {
  await audit.append({
    id: `event-${Math.random()}`,
    agencyId: "agency-a",
    action: "client_created",
    actorUserId: "user-1",
    actorRole: "agency_admin",
    actorLabel: "user-1 (agency admin)",
    subjectType: "client",
    subjectId: "client-bright-dental",
    subjectLabel: "Bright Dental",
    detail: "Client location added.",
    createdAt: NOW_MS,
    ...partial,
  });
}

describe("audit log permissions and tenant isolation", () => {
  it("grants audit:read to admin and operator only", () => {
    expect(roleCan("agency_admin", "audit:read")).toBe(true);
    expect(roleCan("operator", "audit:read")).toBe(true);
    expect(roleCan("client_viewer", "audit:read")).toBe(false);
  });

  it("returns only the session agency events, newest first", async () => {
    const audit = new InMemoryAuditRepository();
    await seedEvent(audit, { id: "a-old", subjectLabel: "Old A", createdAt: NOW_MS });
    await seedEvent(audit, {
      id: "b-event",
      agencyId: "agency-b",
      subjectLabel: "Secret B client",
      createdAt: NOW_MS + 1000,
    });
    await seedEvent(audit, { id: "a-new", subjectLabel: "New A", createdAt: NOW_MS + 2000 });

    const result = await listAudit(audit);
    expect(result.status).toBe(200);
    if (!result.body.ok) throw new Error("expected ok");
    expect(result.body.events.map((event) => event.id)).toEqual(["a-new", "a-old"]);
    expect(JSON.stringify(result.body)).not.toContain("Secret B");
  });

  it("fails closed: no session 401, viewer 403, no secret 503", async () => {
    const audit = new InMemoryAuditRepository();
    expect((await listAudit(audit, { cookieHeader: null })).status).toBe(401);
    expect(
      (await listAudit(audit, { cookieHeader: cookieFor("client_viewer") })).status,
    ).toBe(403);
    expect((await listAudit(audit, { sessionSecret: undefined })).status).toBe(503);
    expect(
      (await listAudit(audit, { cookieHeader: cookieFor("operator") })).status,
    ).toBe(200);
  });

  it("validates limit and rejects unknown query parameters", async () => {
    const audit = new InMemoryAuditRepository();
    for (let index = 0; index < 3; index += 1) {
      await seedEvent(audit, { id: `e-${index}`, createdAt: NOW_MS + index });
    }
    const limited = await listAudit(audit, {
      searchParams: new URLSearchParams("limit=2"),
    });
    expect(limited.status).toBe(200);
    if (!limited.body.ok) throw new Error("expected ok");
    expect(limited.body.events).toHaveLength(2);

    for (const query of ["limit=0", "limit=201", "limit=abc", "limit=1.5", "limit=-1", "limit=1&limit=2", "agencyId=agency-b", "limit=2&foo=bar"]) {
      const result = await listAudit(audit, { searchParams: new URLSearchParams(query) });
      expect(result.status, query).toBe(400);
    }
  });
});

describe("audit events recorded for live actions", () => {
  it("records manual lead creation and status change with the session actor", async () => {
    const audit = new InMemoryAuditRepository();
    const leads = new InMemoryLeadRepository();
    const created = await handleCreateLead(leads, {
      body: {
        clientName: "Bright Dental",
        leadName: "Emma W.",
        enquiry: "Teeth whitening",
        owner: "Sara Khan",
        escalationTarget: "Practice Manager",
        slaMinutes: 5,
      },
      cookieHeader: cookieFor("operator", "agency-a", "op-9"),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
      nowMs: NOW_MS,
      createId: () => "lead-1",
      idempotencyKey: "manual-1",
      audit,
    });
    expect(created.status).toBe(201);

    const duplicate = await handleCreateLead(leads, {
      body: {
        clientName: "Bright Dental",
        leadName: "Emma W.",
        enquiry: "Teeth whitening",
        owner: "Sara Khan",
        escalationTarget: "Practice Manager",
        slaMinutes: 5,
      },
      cookieHeader: cookieFor("operator", "agency-a", "op-9"),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
      nowMs: NOW_MS + 1000,
      idempotencyKey: "manual-1",
      audit,
    });
    expect(duplicate.status).toBe(200);

    const updated = await handleUpdateLeadStatus(leads, {
      leadId: "lead-1",
      body: { status: "booked" },
      cookieHeader: cookieFor("operator", "agency-a", "op-9"),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
      nowMs: NOW_MS + 2000,
      audit,
    });
    expect(updated.status).toBe(200);

    const events = await audit.list("agency-a", 100);
    expect(events.map((event) => event.action)).toEqual([
      "lead_status_changed",
      "lead_created_manual",
    ]);
    expect(events[0]).toMatchObject({
      actorUserId: "op-9",
      actorRole: "operator",
      subjectLabel: "Emma W. at Bright Dental",
    });
    expect(events[0]?.detail).toContain("booked");
  });

  it("records webhook lead creation with the webhook actor, once", async () => {
    const audit = new InMemoryAuditRepository();
    const leads = new InMemoryLeadRepository();
    const input = {
      body: {
        clientName: "Bright Dental",
        leadName: "Emma W.",
        enquiry: "Teeth whitening",
        source: "website_form",
        owner: "Sara Khan",
        escalationTarget: "Practice Manager",
      },
      apiKey: null,
      idempotencyKey: "hook-1",
      agencyId: "agency-a",
      now: NOW_MS,
      createId: () => "lead-hook",
      audit,
    };
    expect((await handleLeadWebhook(leads, input)).status).toBe(201);
    expect((await handleLeadWebhook(leads, input)).status).toBe(200);
    const events = await audit.list("agency-a", 100);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      action: "lead_created_webhook",
      actorUserId: null,
      actorLabel: "webhook",
    });
  });

  it("records sweep alert queued and lead escalated with the system actor", async () => {
    const audit = new InMemoryAuditRepository();
    const leads = new InMemoryLeadRepository();
    const lead: Lead = {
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
      receivedAt: NOW_MS - 10 * 60_000,
      deadlineAt: NOW_MS + 2 * 60_000,
      alertedAt: null,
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
    };
    await leads.create(lead, "key-1");
    const outbox = new InMemoryNotificationOutbox();
    await runEscalationSweep(leads, outbox, "agency-a", NOW_MS, audit);
    await runEscalationSweep(leads, outbox, "agency-a", NOW_MS + 3 * 60_000, audit);
    // A repeat sweep records nothing new.
    await runEscalationSweep(leads, outbox, "agency-a", NOW_MS + 4 * 60_000, audit);

    const events = await audit.list("agency-a", 100);
    expect(events.map((event) => event.action)).toEqual([
      "lead_escalated",
      "sweep_alert_queued",
    ]);
    expect(events.every((event) => event.actorLabel === "system sweep")).toBe(true);
    expect(events[0]?.detail).toContain("Practice Manager");
  });

  it("records client, template and rule changes", async () => {
    const audit = new InMemoryAuditRepository();
    const base = {
      cookieHeader: cookieFor("agency_admin"),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
      nowMs: NOW_MS,
      audit,
    };
    const client = await handleCreateClient(new InMemoryClientRepository(), {
      ...base,
      body: {
        name: "Bright Dental",
        defaultOwner: "Sara Khan",
        escalationTarget: "Practice Manager",
        slaMinutes: 5,
      },
    });
    expect(client.status).toBe(201);

    const templates = new InMemoryTemplateRepository();
    const template = await handleCreateTemplate(templates, {
      ...base,
      body: {
        name: "Fast acknowledgement",
        channel: "sms",
        body: "Hi {{lead_name}}, thanks for contacting {{client_name}}. We are on it.",
      },
      createId: () => "template-1",
    });
    expect(template.status).toBe(201);
    expect(
      (await handleDeleteTemplate(templates, { ...base, id: "template-1" })).status,
    ).toBe(200);

    const rules = new InMemoryRuleRepository();
    const rule = await handleCreateRule(rules, {
      ...base,
      body: {
        name: "Standard 5 minute response",
        slaMinutes: 5,
        alertBeforeMinutes: 3,
        escalationTarget: "Practice Manager",
        maxRecoveryAttempts: 3,
        quietHoursStart: null,
        quietHoursEnd: null,
        isDefault: true,
      },
      createId: () => "rule-1",
    });
    expect(rule.status).toBe(201);
    expect((await handleDeleteRule(rules, { ...base, id: "rule-1" })).status).toBe(200);

    const events = await audit.list("agency-a", 100);
    expect(events.map((event) => event.action)).toEqual([
      "recovery_rule_deleted",
      "recovery_rule_created",
      "template_deleted",
      "template_created",
      "client_created",
    ]);
  });

  it("records lead source create and revoke without key material", async () => {
    const audit = new InMemoryAuditRepository();
    const clients = new InMemoryClientRepository();
    const base = {
      cookieHeader: cookieFor("agency_admin"),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
      nowMs: NOW_MS,
      audit,
    };
    await handleCreateClient(clients, {
      ...base,
      body: {
        name: "Bright Dental",
        defaultOwner: "Sara Khan",
        escalationTarget: "Practice Manager",
        slaMinutes: 5,
      },
    });
    const sources = new InMemoryLeadSourceRepository();
    const fakeKey = "lrk_testkeymaterial123";
    const created = await handleCreateLeadSource(sources, clients, {
      ...base,
      body: { clientName: "Bright Dental", name: "Website form", kind: "website_form" },
      createId: () => "source-1",
      generateKey: () => fakeKey,
    });
    expect(created.status).toBe(201);
    const revoked = await handleRevokeLeadSource(sources, {
      ...base,
      id: "source-1",
      nowMs: NOW_MS + 1000,
    });
    expect(revoked.status).toBe(200);
    const revokedAgain = await handleRevokeLeadSource(sources, {
      ...base,
      id: "source-1",
      nowMs: NOW_MS + 2000,
    });
    expect(revokedAgain.status).toBe(200);

    const events = await audit.list("agency-a", 100);
    expect(events.map((event) => event.action)).toEqual([
      "lead_source_revoked",
      "lead_source_created",
      "client_created",
    ]);
    const serialised = JSON.stringify(events);
    expect(serialised).not.toContain(fakeKey);
    expect(serialised).not.toContain("testkeymaterial");
    expect(events[1]?.detail).toContain(fakeKey.slice(0, 12));
  });

  it("never breaks the primary action when recording fails", async () => {
    const failing: AuditRepository = {
      append: async () => {
        throw new Error("store unavailable");
      },
      list: async () => [],
    };
    const recorded = await recordAuditEvent(failing, {
      agencyId: "agency-a",
      action: "client_created",
      actorUserId: "user-1",
      actorRole: "agency_admin",
      actorLabel: "user-1 (agency admin)",
      subjectType: "client",
      subjectId: "client-1",
      subjectLabel: "Bright Dental",
      detail: "Client location added.",
      createdAt: NOW_MS,
    });
    expect(recorded).toBe(false);

    const created = await handleCreateClient(new InMemoryClientRepository(), {
      body: {
        name: "Bright Dental",
        defaultOwner: "Sara Khan",
        escalationTarget: "Practice Manager",
        slaMinutes: 5,
      },
      cookieHeader: cookieFor("agency_admin"),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
      nowMs: NOW_MS,
      audit: failing,
    });
    expect(created.status).toBe(201);
  });
});

describe("audit log client parser", () => {
  it("parses a valid body and labels actions", async () => {
    const audit = new InMemoryAuditRepository();
    await seedEvent(audit, { id: "e-1" });
    const events = await audit.list("agency-a", 100);
    const parsed = parseAuditEventsBody({ ok: true, events });
    expect(parsed).toHaveLength(1);
    expect(auditActionLabel("lead_escalated")).toBe("Lead escalated");
  });

  it("fails closed on malformed events", async () => {
    const audit = new InMemoryAuditRepository();
    await seedEvent(audit, { id: "e-1" });
    const [event] = await audit.list("agency-a", 100);
    expect(parseAuditEventsBody(null)).toBeNull();
    expect(parseAuditEventsBody({ ok: true, events: "nope" })).toBeNull();
    expect(
      parseAuditEventsBody({ ok: true, events: [{ ...event, action: "made_up" }] }),
    ).toBeNull();
    expect(
      parseAuditEventsBody({ ok: true, events: [{ ...event, createdAt: "now" }] }),
    ).toBeNull();
    expect(
      parseAuditEventsBody({ ok: true, events: [{ ...event, detail: "" }] }),
    ).toBeNull();
    expect(
      parseAuditEventsBody({
        ok: true,
        events: Array.from({ length: 201 }, () => event),
      }),
    ).toBeNull();
  });
});
