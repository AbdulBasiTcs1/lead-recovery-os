import { describe, expect, it } from "vitest";
import {
  applyUpdatedLead,
  availableLeadActions,
  leadActionErrorMessage,
  parseUpdatedLead,
} from "../src/domain/authenticated-leads";
import type { Lead, LeadStatus } from "../src/domain/types";
import { InMemoryLeadRepository } from "../src/server/lead-repository";
import { handleUpdateLeadStatus } from "../src/server/leads-api";
import { FixedWindowRateLimiter } from "../src/server/rate-limit";
import { createSessionToken, SESSION_COOKIE_NAME } from "../src/server/session";

const SECRET = "test-session-secret-with-enough-length-123456";
const NOW_SECONDS = 1_800_000_000;
const NOW_MS = NOW_SECONDS * 1000;

function lead(id: string, agencyId: string, status: LeadStatus = "awaiting_response"): Lead {
  return {
    id,
    agencyId,
    clientId: "client-1",
    clientName: "Bright Dental",
    leadName: "Emma W.",
    enquiry: "Teeth whitening",
    source: "website_form",
    sourceLabel: "Website form",
    channelLabel: "Email",
    owner: "Sara Khan",
    escalationTarget: "Practice Manager",
    status,
    receivedAt: NOW_MS - 60_000,
    deadlineAt: NOW_MS + 240_000,
    alertedAt: null,
    escalatedAt: null,
    recoverySentAt: null,
    respondedAt: status === "replied" || status === "booked" ? NOW_MS - 30_000 : null,
    bookedAt: status === "booked" ? NOW_MS - 30_000 : null,
    sequenceStep: 0,
    recoveryRuleName: null,
    alertBeforeMinutes: 3,
    maxRecoveryAttempts: null,
    messageDraft: "",
    demo: false,
  };
}

function cookieFor(role: "agency_admin" | "operator" | "client_viewer", agencyId = "agency-a") {
  const token = createSessionToken(
    {
      userId: "user-1",
      agencyId,
      role,
      clientIds: role === "client_viewer" ? ["client-1"] : [],
    },
    SECRET,
    NOW_SECONDS,
  );
  return `${SESSION_COOKIE_NAME}=${token}`;
}

async function seededRepository() {
  const repository = new InMemoryLeadRepository();
  await repository.create(lead("lead-1", "agency-a"), "key-1");
  await repository.create(lead("lead-2", "agency-b"), "key-2");
  await repository.create(lead("lead-3", "agency-a", "booked"), "key-3");
  return repository;
}

function update(
  repository: InMemoryLeadRepository,
  overrides: Partial<Parameters<typeof handleUpdateLeadStatus>[1]> = {},
) {
  return handleUpdateLeadStatus(repository, {
    leadId: "lead-1",
    body: { status: "replied" },
    cookieHeader: cookieFor("operator"),
    sessionSecret: SECRET,
    nowSeconds: NOW_SECONDS + 60,
    nowMs: NOW_MS + 60_000,
    ...overrides,
  });
}

describe("authenticated lead status actions", () => {
  it("marks a lead replied, then booked, stamping response and booking times", async () => {
    const repository = await seededRepository();
    const replied = await update(repository);
    expect(replied.status).toBe(200);
    if (!replied.body.ok) throw new Error("expected ok");
    expect(replied.body.lead.status).toBe("replied");
    expect(replied.body.lead.respondedAt).toBe(NOW_MS + 60_000);
    expect(replied.body.lead.bookedAt).toBeNull();

    const booked = await update(repository, { body: { status: "booked" } });
    expect(booked.status).toBe(200);
    if (!booked.body.ok) throw new Error("expected ok");
    expect(booked.body.lead.status).toBe("booked");
    expect(booked.body.lead.respondedAt).toBe(NOW_MS + 60_000);
    expect(booked.body.lead.bookedAt).toBe(NOW_MS + 60_000);
    expect((await repository.getById("agency-a", "lead-1"))?.status).toBe("booked");
  });

  it("treats repeating the current status as an idempotent no-op", async () => {
    const repository = await seededRepository();
    const result = await update(repository, {
      leadId: "lead-3",
      body: { status: "booked" },
    });
    expect(result.status).toBe(200);
    if (!result.body.ok) throw new Error("expected ok");
    expect(result.body.lead.bookedAt).toBe(NOW_MS - 30_000);
  });

  it("rejects moves out of a terminal status with 409 and the current status", async () => {
    const repository = await seededRepository();
    const result = await update(repository, {
      leadId: "lead-3",
      body: { status: "lost" },
    });
    expect(result.status).toBe(409);
    if (result.body.ok) throw new Error("expected error");
    expect(result.body.error.code).toBe("invalid_transition");
    expect(result.body.error.currentStatus).toBe("booked");
    expect((await repository.getById("agency-a", "lead-3"))?.status).toBe("booked");
  });

  it("returns the same generic 404 for another agency lead and a missing lead", async () => {
    const repository = await seededRepository();
    const crossTenant = await update(repository, { leadId: "lead-2" });
    const missing = await update(repository, { leadId: "lead-nope" });
    expect(crossTenant.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(crossTenant.body).toEqual(missing.body);
    expect((await repository.getById("agency-b", "lead-2"))?.status).toBe(
      "awaiting_response",
    );
  });

  it("fails closed without auth config, without a session, and for client viewers", async () => {
    const repository = await seededRepository();
    expect((await update(repository, { sessionSecret: undefined })).status).toBe(503);
    expect((await update(repository, { cookieHeader: null })).status).toBe(401);
    expect(
      (await update(repository, { cookieHeader: cookieFor("client_viewer") })).status,
    ).toBe(403);
    expect((await repository.getById("agency-a", "lead-1"))?.status).toBe(
      "awaiting_response",
    );
  });

  it("rejects invalid bodies, spoofed tenant fields and malformed ids", async () => {
    const repository = await seededRepository();
    for (const body of [
      { status: "awaiting_response" },
      { status: "replied", agencyId: "agency-b" },
      { status: 42 },
      {},
      null,
      "replied",
    ]) {
      expect((await update(repository, { body })).status).toBe(400);
    }
    expect((await update(repository, { leadId: "../lead-1" })).status).toBe(404);
    expect((await update(repository, { leadId: "" })).status).toBe(404);
  });

  it("rate limits repeated updates per agency user", async () => {
    const repository = await seededRepository();
    const rateLimiter = new FixedWindowRateLimiter(2, 60_000);
    expect((await update(repository, { rateLimiter })).status).toBe(200);
    expect(
      (await update(repository, { rateLimiter, body: { status: "booked" } })).status,
    ).toBe(200);
    const limited = await update(repository, {
      rateLimiter,
      body: { status: "booked" },
    });
    expect(limited.status).toBe(429);
    expect(limited.retryAfterSeconds).toBeGreaterThan(0);
  });
});

describe("lead action view helpers", () => {
  it("offers only transitions the domain guard accepts", () => {
    expect(availableLeadActions(lead("a", "agency-a")).map((a) => a.status)).toEqual([
      "replied",
      "booked",
      "lost",
    ]);
    expect(
      availableLeadActions(lead("a", "agency-a", "replied")).map((a) => a.status),
    ).toEqual(["booked", "lost"]);
    for (const status of ["booked", "lost", "opted_out"] as const) {
      expect(availableLeadActions(lead("a", "agency-a", status))).toEqual([]);
    }
  });

  it("parses update responses fail closed and applies them sorted", () => {
    const waiting = lead("lead-1", "agency-a");
    const other = { ...lead("lead-9", "agency-a"), deadlineAt: NOW_MS + 60_000 };
    const updated = { ...waiting, status: "booked" as const, bookedAt: NOW_MS };
    expect(parseUpdatedLead({ ok: true, lead: updated })).toEqual(updated);
    expect(parseUpdatedLead({ ok: true, lead: { ...updated, status: "nope" } })).toBeNull();
    expect(parseUpdatedLead({ ok: false, lead: updated })).toBeNull();
    expect(parseUpdatedLead(null)).toBeNull();

    const applied = applyUpdatedLead([waiting, other], updated);
    expect(applied.map((item) => item.id)).toEqual(["lead-9", "lead-1"]);
    expect(applied[1]?.status).toBe("booked");
  });

  it("maps failures to plain copy", () => {
    expect(leadActionErrorMessage(409, "invalid_transition")).toContain("already moved");
    expect(leadActionErrorMessage(404, "lead_not_found")).toContain("no longer");
    expect(leadActionErrorMessage(403, "permission_denied")).toContain("cannot update");
    expect(leadActionErrorMessage(500, null)).toContain("did not save");
  });
});
