import { describe, expect, it } from "vitest";
import {
  assertCanAccessLead,
  assertPermission,
  canAccessLead,
  scopeLeadsToTenant,
  TenantAccessError,
  type TenantContext,
} from "../src/domain/tenancy";
import { InMemoryLeadRepository } from "../src/server/lead-repository";
import { handleLeadWebhook } from "../src/server/webhook-service";

const payload = {
  clientName: "Bright Dental",
  leadName: "Emma W.",
  enquiry: "Teeth whitening",
  source: "website_form",
  owner: "Sara Khan",
  escalationTarget: "Practice Manager",
} as const;

const adminA: TenantContext = {
  agencyId: "agency-a",
  userId: "user-a",
  role: "agency_admin",
  clientIds: [],
};
const viewerA: TenantContext = {
  agencyId: "agency-a",
  userId: "viewer-a",
  role: "client_viewer",
  clientIds: ["client-bright-dental"],
};

describe("tenant isolation", () => {
  it("scopes idempotency keys per agency", async () => {
    const repository = new InMemoryLeadRepository();
    const first = await handleLeadWebhook(repository, {
      body: payload,
      apiKey: null,
      idempotencyKey: "shared-key",
      agencyId: "agency-a",
      now: 1_000,
      createId: () => "lead-a",
    });
    const second = await handleLeadWebhook(repository, {
      body: payload,
      apiKey: null,
      idempotencyKey: "shared-key",
      agencyId: "agency-b",
      now: 1_000,
      createId: () => "lead-b",
    });

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    await expect(repository.list("agency-a")).resolves.toHaveLength(1);
    await expect(repository.list("agency-b")).resolves.toHaveLength(1);
  });

  it("hides leads from other agencies on read and update", async () => {
    const repository = new InMemoryLeadRepository();
    await handleLeadWebhook(repository, {
      body: payload,
      apiKey: null,
      idempotencyKey: "key-1",
      agencyId: "agency-a",
      now: 1_000,
      createId: () => "lead-a",
    });

    await expect(repository.getById("agency-b", "lead-a")).resolves.toBeNull();
    const lead = await repository.getById("agency-a", "lead-a");
    if (!lead) throw new Error("lead missing");
    await expect(
      repository.update("agency-b", { ...lead, status: "booked" }),
    ).resolves.toBeNull();
    await expect(repository.getById("agency-a", "lead-a")).resolves.toMatchObject({
      status: "awaiting_response",
    });
  });

  it("rejects a spoofed agencyId in the webhook payload", async () => {
    const repository = new InMemoryLeadRepository();
    const result = await handleLeadWebhook(repository, {
      body: { ...payload, agencyId: "agency-b" },
      apiKey: null,
      idempotencyKey: "spoof-1",
      agencyId: "agency-a",
    });
    expect(result.status).toBe(400);
    await expect(repository.list("agency-b")).resolves.toHaveLength(0);
  });

  it("limits client viewers to their own client locations", async () => {
    const repository = new InMemoryLeadRepository();
    await handleLeadWebhook(repository, {
      body: payload,
      apiKey: null,
      idempotencyKey: "key-2",
      agencyId: "agency-a",
      now: 1_000,
      createId: () => "lead-dental",
    });
    await handleLeadWebhook(repository, {
      body: { ...payload, clientName: "North Roofing" },
      apiKey: null,
      idempotencyKey: "key-3",
      agencyId: "agency-a",
      now: 1_000,
      createId: () => "lead-roofing",
    });

    const leads = await repository.list("agency-a");
    expect(scopeLeadsToTenant(adminA, leads)).toHaveLength(2);
    const viewerLeads = scopeLeadsToTenant(viewerA, leads);
    expect(viewerLeads.map((lead) => lead.id)).toEqual(["lead-dental"]);

    const roofing = leads.find((lead) => lead.id === "lead-roofing");
    if (!roofing) throw new Error("lead missing");
    expect(canAccessLead(viewerA, roofing)).toBe(false);
    expect(() => assertCanAccessLead(viewerA, roofing)).toThrow(TenantAccessError);
    expect(() => assertPermission(viewerA, "leads:write")).toThrow(TenantAccessError);
    expect(() => assertPermission(adminA, "leads:write")).not.toThrow();
  });
});
