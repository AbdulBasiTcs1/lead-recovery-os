import { describe, expect, it } from "vitest";
import {
  applyCreatedLead,
  manualLeadErrorMessage,
  parseCreatedLead,
  validateManualLeadForm,
} from "../src/domain/authenticated-leads";
import { InMemoryLeadRepository } from "../src/server/lead-repository";
import { handleCreateLead } from "../src/server/leads-api";
import { FixedWindowRateLimiter } from "../src/server/rate-limit";
import { createSessionToken, SESSION_COOKIE_NAME } from "../src/server/session";

const SECRET = "test-session-secret-with-enough-length-123456";
const NOW_SECONDS = 1_800_000_000;
const NOW_MS = NOW_SECONDS * 1000;

const VALID = {
  clientName: "Bright Dental",
  leadName: "Emma W.",
  enquiry: "Teeth whitening",
  owner: "Sara Khan",
  escalationTarget: "Practice Manager",
  slaMinutes: 5,
};

function cookieFor(role: "agency_admin" | "operator" | "client_viewer", agencyId = "agency-a") {
  const token = createSessionToken(
    {
      userId: "user-1",
      agencyId,
      role,
      clientIds: role === "client_viewer" ? ["client-bright-dental"] : [],
    },
    SECRET,
    NOW_SECONDS,
  );
  return `${SESSION_COOKIE_NAME}=${token}`;
}

function create(
  repository: InMemoryLeadRepository,
  overrides: Partial<Parameters<typeof handleCreateLead>[1]> = {},
) {
  return handleCreateLead(repository, {
    body: VALID,
    cookieHeader: cookieFor("operator"),
    sessionSecret: SECRET,
    nowSeconds: NOW_SECONDS + 60,
    nowMs: NOW_MS,
    createId: () => "lead-manual-1",
    ...overrides,
  });
}

describe("manual lead creation", () => {
  it("creates a waiting manual entry lead scoped to the session agency", async () => {
    const repository = new InMemoryLeadRepository();
    const result = await create(repository, { idempotencyKey: "manual-key-1" });
    expect(result.status).toBe(201);
    if (!result.body.ok) throw new Error("expected ok");
    expect(result.body.duplicate).toBe(false);
    expect(result.body.lead).toMatchObject({
      id: "lead-manual-1",
      agencyId: "agency-a",
      clientId: "client-bright-dental",
      source: "manual_entry",
      sourceLabel: "Manual entry",
      status: "awaiting_response",
      receivedAt: NOW_MS,
      deadlineAt: NOW_MS + 5 * 60_000,
      demo: false,
    });
    expect(await repository.list("agency-a")).toHaveLength(1);
    expect(await repository.list("agency-b")).toHaveLength(0);
  });

  it("returns the same lead for a retried submit with the same idempotency key", async () => {
    const repository = new InMemoryLeadRepository();
    const first = await create(repository, { idempotencyKey: "manual-key-1" });
    const retry = await create(repository, {
      idempotencyKey: "manual-key-1",
      createId: () => "lead-manual-2",
    });
    expect(first.status).toBe(201);
    expect(retry.status).toBe(200);
    if (!retry.body.ok) throw new Error("expected ok");
    expect(retry.body.duplicate).toBe(true);
    expect(retry.body.lead.id).toBe("lead-manual-1");
    expect(await repository.list("agency-a")).toHaveLength(1);
  });

  it("rejects spoofed tenant, status and demo fields", async () => {
    const repository = new InMemoryLeadRepository();
    for (const spoof of [
      { ...VALID, agencyId: "agency-b" },
      { ...VALID, clientId: "client-other" },
      { ...VALID, status: "booked" },
      { ...VALID, demo: true },
      { ...VALID, source: "website_form" },
    ]) {
      const result = await create(repository, { body: spoof });
      expect(result.status).toBe(400);
    }
    expect(await repository.list("agency-a")).toHaveLength(0);
  });

  it("requires leads:write and a valid session", async () => {
    const repository = new InMemoryLeadRepository();
    expect((await create(repository, { cookieHeader: cookieFor("client_viewer") })).status).toBe(403);
    expect((await create(repository, { cookieHeader: null })).status).toBe(401);
    expect((await create(repository, { sessionSecret: undefined })).status).toBe(503);
  });

  it("validates fields, control characters, sla and idempotency key length", async () => {
    const repository = new InMemoryLeadRepository();
    expect((await create(repository, { body: { ...VALID, leadName: "  " } })).status).toBe(400);
    expect((await create(repository, { body: { ...VALID, enquiry: "Hi\u0007there" } })).status).toBe(400);
    expect((await create(repository, { body: { ...VALID, slaMinutes: 0 } })).status).toBe(400);
    expect((await create(repository, { body: { ...VALID, slaMinutes: 1441 } })).status).toBe(400);
    expect((await create(repository, { idempotencyKey: "x".repeat(201) })).status).toBe(400);
    const missing = await create(repository, { body: { clientName: "Bright Dental" } });
    expect(missing.status).toBe(400);
    if (missing.body.ok) throw new Error("expected error");
    expect(missing.body.error.details?.length).toBeGreaterThan(0);
  });

  it("defaults the response target to 5 minutes and rate limits per user", async () => {
    const repository = new InMemoryLeadRepository();
    const withoutSla = { ...VALID, slaMinutes: undefined };
    const result = await create(repository, { body: withoutSla });
    expect(result.status).toBe(201);
    if (!result.body.ok) throw new Error("expected ok");
    expect(result.body.lead.deadlineAt - result.body.lead.receivedAt).toBe(5 * 60_000);

    const limiter = new FixedWindowRateLimiter(1, 60_000);
    expect((await create(repository, { rateLimiter: limiter, createId: () => "a" })).status).toBe(201);
    const limited = await create(repository, { rateLimiter: limiter, createId: () => "b" });
    expect(limited.status).toBe(429);
    expect(limited.retryAfterSeconds).toBeGreaterThan(0);
  });
});

describe("manual lead form domain", () => {
  it("trims values, defaults sla and reports plain field errors", () => {
    const ok = validateManualLeadForm({
      clientName: " Bright Dental ",
      leadName: "Emma W.",
      enquiry: "Teeth whitening",
      owner: "Sara Khan",
      escalationTarget: "Practice Manager",
      slaMinutes: "",
    });
    expect(ok).toEqual({ ok: true, payload: { ...VALID, slaMinutes: 5 } });

    const bad = validateManualLeadForm({
      clientName: "",
      leadName: "Emma W.",
      enquiry: "Teeth whitening",
      owner: "Sara Khan",
      escalationTarget: "Practice Manager",
      slaMinutes: "0",
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.errors.clientName).toContain("required");
      expect(bad.errors.slaMinutes).toContain("1 to 1440");
    }
  });

  it("parses created leads fail closed and dedupes on apply", async () => {
    const repository = new InMemoryLeadRepository();
    const result = await create(repository);
    if (!result.body.ok) throw new Error("expected ok");
    const parsed = parseCreatedLead({ ok: true, duplicate: false, lead: result.body.lead });
    expect(parsed?.id).toBe("lead-manual-1");
    expect(parseCreatedLead({ ok: true, lead: { id: "x" } })).toBeNull();
    expect(parseCreatedLead(null)).toBeNull();
    const applied = applyCreatedLead([result.body.lead], result.body.lead);
    expect(applied).toHaveLength(1);
  });

  it("maps failures to plain copy", () => {
    expect(manualLeadErrorMessage(403, "permission_denied")).toContain("cannot add leads");
    expect(manualLeadErrorMessage(429, "rate_limited")).toContain("Wait a moment");
    expect(manualLeadErrorMessage(0, null)).toContain("did not save");
  });
});
