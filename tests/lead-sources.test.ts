import { describe, expect, it } from "vitest";
import {
  applyLeadSource,
  leadSourceErrorMessage,
  parseCreatedLeadSource,
  parseLeadSourcesBody,
  parseRevokedLeadSource,
  validateLeadSourceForm,
} from "../src/domain/lead-sources";
import { roleCan } from "../src/domain/workspace";
import { InMemoryClientRepository } from "../src/server/client-repository";
import { handleCreateClient } from "../src/server/clients-api";
import { InMemoryLeadRepository } from "../src/server/lead-repository";
import { InMemoryLeadSourceRepository } from "../src/server/lead-source-repository";
import {
  handleCreateLeadSource,
  handleListLeadSources,
  handleRevokeLeadSource,
} from "../src/server/lead-sources-api";
import { FixedWindowRateLimiter } from "../src/server/rate-limit";
import { createSessionToken, SESSION_COOKIE_NAME } from "../src/server/session";
import { handleLeadWebhook } from "../src/server/webhook-service";

const SECRET = "test-session-secret-with-enough-length-123456";
const NOW_SECONDS = 1_800_000_000;
const NOW_MS = NOW_SECONDS * 1000;
const FIXED_KEY = "lrk_testkeytestkeytestkeytestkeytestkey1234";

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

async function setup() {
  const clients = new InMemoryClientRepository();
  const sources = new InMemoryLeadSourceRepository();
  const createdClient = await handleCreateClient(clients, {
    body: {
      name: "Bright Dental",
      defaultOwner: "Sara Khan",
      escalationTarget: "Practice Manager",
      slaMinutes: 7,
    },
    cookieHeader: cookieFor("agency_admin"),
    sessionSecret: SECRET,
    nowSeconds: NOW_SECONDS + 60,
    nowMs: NOW_MS,
  });
  if (createdClient.status !== 201) throw new Error("client setup failed");
  return { clients, sources };
}

function createSource(
  sources: InMemoryLeadSourceRepository,
  clients: InMemoryClientRepository,
  overrides: Partial<Parameters<typeof handleCreateLeadSource>[2]> = {},
) {
  return handleCreateLeadSource(sources, clients, {
    body: { clientName: "Bright Dental", name: "Website contact form", kind: "website_form" },
    cookieHeader: cookieFor("agency_admin"),
    sessionSecret: SECRET,
    nowSeconds: NOW_SECONDS + 60,
    nowMs: NOW_MS,
    createId: () => "source-1",
    generateKey: () => FIXED_KEY,
    ...overrides,
  });
}

describe("lead sources API", () => {
  it("creates a source with a one time key and stores only its hash", async () => {
    const { clients, sources } = await setup();
    const result = await createSource(sources, clients);
    expect(result.status).toBe(201);
    if (!result.body.ok || !("apiKey" in result.body)) throw new Error("expected apiKey");
    expect(result.body.apiKey).toBe(FIXED_KEY);
    expect(result.body.source).toMatchObject({
      id: "source-1",
      agencyId: "agency-a",
      clientId: "client-bright-dental",
      clientName: "Bright Dental",
      kind: "website_form",
      keyPrefix: FIXED_KEY.slice(0, 12),
      defaultOwner: "Sara Khan",
      escalationTarget: "Practice Manager",
      slaMinutes: 7,
      lastUsedAt: null,
      revokedAt: null,
    });
    expect(JSON.stringify(result.body.source)).not.toContain(FIXED_KEY);
    expect(JSON.stringify(await sources.list("agency-a"))).not.toContain("keyHash");
    expect(await sources.list("agency-b")).toHaveLength(0);
  });

  it("only agency admins can create or revoke, operators can read", async () => {
    const { clients, sources } = await setup();
    expect(roleCan("agency_admin", "integrations:write")).toBe(true);
    expect(roleCan("operator", "integrations:write")).toBe(false);
    expect(roleCan("operator", "integrations:read")).toBe(true);
    expect(roleCan("client_viewer", "integrations:read")).toBe(false);
    expect(
      (await createSource(sources, clients, { cookieHeader: cookieFor("operator") })).status,
    ).toBe(403);
    expect(
      (await createSource(sources, clients, { cookieHeader: cookieFor("client_viewer") })).status,
    ).toBe(403);
    expect((await createSource(sources, clients, { cookieHeader: null })).status).toBe(401);
    expect((await createSource(sources, clients, { sessionSecret: undefined })).status).toBe(503);
    await createSource(sources, clients);
    const list = await handleListLeadSources(sources, {
      cookieHeader: cookieFor("operator"),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
    });
    expect(list.status).toBe(200);
    const revoke = await handleRevokeLeadSource(sources, {
      id: "source-1",
      cookieHeader: cookieFor("operator"),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
      nowMs: NOW_MS,
    });
    expect(revoke.status).toBe(403);
  });

  it("requires a saved client in the same agency and rejects spoofed fields", async () => {
    const { clients, sources } = await setup();
    const missing = await createSource(sources, clients, {
      body: { clientName: "North Roofing", name: "Form", kind: "website_form" },
    });
    expect(missing.status).toBe(404);
    if (missing.body.ok) throw new Error("expected error");
    expect(missing.body.error.code).toBe("client_not_found");
    const otherAgency = await createSource(sources, clients, {
      cookieHeader: cookieFor("agency_admin", "agency-b"),
    });
    expect(otherAgency.status).toBe(404);
    expect(
      (
        await createSource(sources, clients, {
          body: {
            clientName: "Bright Dental",
            name: "Form",
            kind: "website_form",
            agencyId: "agency-b",
          },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await createSource(sources, clients, {
          body: { clientName: "Bright Dental", name: "Form", kind: "manual_entry" },
        })
      ).status,
    ).toBe(400);
    expect(await sources.list("agency-a")).toHaveLength(0);
  });

  it("rejects duplicate active names, allows recreation after revoke, revoke is idempotent", async () => {
    const { clients, sources } = await setup();
    await createSource(sources, clients);
    const duplicate = await createSource(sources, clients, {
      body: { clientName: "bright dental", name: "website contact form", kind: "crm_webhook" },
      createId: () => "source-2",
    });
    expect(duplicate.status).toBe(409);
    const revokeInput = {
      id: "source-1",
      cookieHeader: cookieFor("agency_admin"),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
      nowMs: NOW_MS + 1000,
    };
    const revoked = await handleRevokeLeadSource(sources, revokeInput);
    expect(revoked.status).toBe(200);
    if (!revoked.body.ok || !("source" in revoked.body)) throw new Error("expected source");
    expect(revoked.body.source.revokedAt).toBe(NOW_MS + 1000);
    const revokedAgain = await handleRevokeLeadSource(sources, {
      ...revokeInput,
      nowMs: NOW_MS + 2000,
    });
    expect(revokedAgain.status).toBe(200);
    if (!revokedAgain.body.ok || !("source" in revokedAgain.body)) throw new Error("expected source");
    expect(revokedAgain.body.source.revokedAt).toBe(NOW_MS + 1000);
    const otherAgency = await handleRevokeLeadSource(sources, {
      ...revokeInput,
      cookieHeader: cookieFor("agency_admin", "agency-b"),
    });
    expect(otherAgency.status).toBe(404);
    const recreated = await createSource(sources, clients, { createId: () => "source-3" });
    expect(recreated.status).toBe(201);
  });

  it("rate limits repeated source creation", async () => {
    const { clients, sources } = await setup();
    const limiter = new FixedWindowRateLimiter(1, 60_000);
    expect((await createSource(sources, clients, { rateLimiter: limiter })).status).toBe(201);
    const limited = await createSource(sources, clients, {
      body: { clientName: "Bright Dental", name: "Google Ads form", kind: "google_ads" },
      createId: () => "source-2",
      rateLimiter: limiter,
    });
    expect(limited.status).toBe(429);
    expect(limited.retryAfterSeconds).toBeGreaterThan(0);
  });
});

describe("lead source webhook routing", () => {
  it("routes a minimal payload by key to the right agency, client and owner", async () => {
    const { clients, sources } = await setup();
    await createSource(sources, clients);
    const leads = new InMemoryLeadRepository();
    const result = await handleLeadWebhook(leads, {
      body: { leadName: "Emma W.", enquiry: "Teeth whitening" },
      apiKey: FIXED_KEY,
      idempotencyKey: "form-1",
      leadSources: sources,
      now: NOW_MS,
      createId: () => "lead-1",
    });
    expect(result.status).toBe(201);
    expect(result.body).toMatchObject({
      ok: true,
      lead: {
        agencyId: "agency-a",
        clientId: "client-bright-dental",
        clientName: "Bright Dental",
        source: "website_form",
        sourceLabel: "Website contact form",
        owner: "Sara Khan",
        escalationTarget: "Practice Manager",
        deadlineAt: NOW_MS + 7 * 60_000,
      },
    });
    const listed = await sources.list("agency-a");
    expect(listed[0]?.lastUsedAt).toBe(NOW_MS);
  });

  it("rejects unknown and revoked source keys with a generic 401", async () => {
    const { clients, sources } = await setup();
    await createSource(sources, clients);
    const leads = new InMemoryLeadRepository();
    const unknown = await handleLeadWebhook(leads, {
      body: { leadName: "Emma W.", enquiry: "Teeth whitening" },
      apiKey: "lrk_unknownunknownunknownunknownunknown12",
      idempotencyKey: "form-2",
      leadSources: sources,
      now: NOW_MS,
    });
    expect(unknown.status).toBe(401);
    await handleRevokeLeadSource(sources, {
      id: "source-1",
      cookieHeader: cookieFor("agency_admin"),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
      nowMs: NOW_MS,
    });
    const revoked = await handleLeadWebhook(leads, {
      body: { leadName: "Emma W.", enquiry: "Teeth whitening" },
      apiKey: FIXED_KEY,
      idempotencyKey: "form-3",
      leadSources: sources,
      now: NOW_MS,
    });
    expect(revoked.status).toBe(401);
    expect(await leads.list("agency-a")).toHaveLength(0);
  });

  it("rejects payload routing that conflicts with the source key", async () => {
    const { clients, sources } = await setup();
    await createSource(sources, clients);
    const leads = new InMemoryLeadRepository();
    for (const body of [
      { leadName: "Emma W.", enquiry: "X", clientName: "North Roofing" },
      { leadName: "Emma W.", enquiry: "X", owner: "Someone Else" },
      { leadName: "Emma W.", enquiry: "X", slaMinutes: 60 },
      { leadName: "Emma W.", enquiry: "X", source: "google_ads" },
      { leadName: "Emma W.", enquiry: "X", agencyId: "agency-b" },
    ]) {
      const result = await handleLeadWebhook(leads, {
        body,
        apiKey: FIXED_KEY,
        idempotencyKey: `conflict-${JSON.stringify(body)}`,
        leadSources: sources,
        now: NOW_MS,
      });
      expect(result.status).toBe(400);
    }
    expect(await leads.list("agency-a")).toHaveLength(0);
  });

  it("still requires routing fields without a source key", async () => {
    const leads = new InMemoryLeadRepository();
    const result = await handleLeadWebhook(leads, {
      body: { leadName: "Emma W.", enquiry: "Teeth whitening" },
      apiKey: null,
      idempotencyKey: "plain-1",
      now: NOW_MS,
    });
    expect(result.status).toBe(400);
    expect(result.body).toMatchObject({ ok: false, error: { code: "invalid_payload" } });
  });
});

describe("lead sources panel logic", () => {
  const source = {
    id: "source-1",
    agencyId: "agency-a",
    clientId: "client-bright-dental",
    clientName: "Bright Dental",
    name: "Website contact form",
    kind: "website_form",
    keyPrefix: FIXED_KEY.slice(0, 12),
    defaultOwner: "Sara Khan",
    escalationTarget: "Practice Manager",
    slaMinutes: 7,
    createdAt: NOW_MS,
    lastUsedAt: null,
    revokedAt: null,
  } as const;

  it("parses valid payloads and rejects malformed ones whole", () => {
    expect(parseLeadSourcesBody({ ok: true, sources: [source] })).toEqual([source]);
    expect(parseLeadSourcesBody({ ok: true, sources: [{ ...source, kind: "manual_entry" }] })).toBeNull();
    expect(parseLeadSourcesBody({ ok: true, sources: [{ ...source, keyPrefix: "nope" }] })).toBeNull();
    expect(parseCreatedLeadSource({ ok: true, source, apiKey: FIXED_KEY })).toEqual({
      source,
      apiKey: FIXED_KEY,
    });
    expect(parseCreatedLeadSource({ ok: true, source, apiKey: "lrk_short" })).toBeNull();
    expect(parseRevokedLeadSource({ ok: true, source })).toBeNull();
    expect(
      parseRevokedLeadSource({ ok: true, source: { ...source, revokedAt: NOW_MS } }),
    ).toMatchObject({ revokedAt: NOW_MS });
  });

  it("validates the form, applies sources sorted and maps errors to plain copy", () => {
    expect(
      validateLeadSourceForm({
        clientName: " Bright Dental ",
        name: " Website contact form ",
        kind: "website_form",
      }),
    ).toEqual({
      ok: true,
      payload: { clientName: "Bright Dental", name: "Website contact form", kind: "website_form" },
    });
    const invalid = validateLeadSourceForm({ clientName: "", name: "", kind: "nope" });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.errors.clientName).toBeTruthy();
      expect(invalid.errors.name).toBeTruthy();
      expect(invalid.errors.kind).toBeTruthy();
    }
    const applied = applyLeadSource(
      [{ ...source, id: "source-2", clientName: "North Roofing" }],
      source,
    );
    expect(applied.map((entry) => entry.clientName)).toEqual(["Bright Dental", "North Roofing"]);
    expect(leadSourceErrorMessage(403, null)).toContain("agency admin");
    expect(leadSourceErrorMessage(404, "client_not_found")).toContain("Save that client");
    expect(leadSourceErrorMessage(0, null)).toContain("could not be saved");
  });
});
