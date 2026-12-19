import { describe, expect, it } from "vitest";
import {
  applyCreatedClient,
  clientErrorMessage,
  parseClientsBody,
  parseCreatedClient,
  validateClientForm,
} from "../src/domain/clients";
import { InMemoryClientRepository } from "../src/server/client-repository";
import { handleCreateClient, handleListClients } from "../src/server/clients-api";
import { FixedWindowRateLimiter } from "../src/server/rate-limit";
import { createSessionToken, SESSION_COOKIE_NAME } from "../src/server/session";

const SECRET = "test-session-secret-with-enough-length-123456";
const NOW_SECONDS = 1_800_000_000;
const NOW_MS = NOW_SECONDS * 1000;

const VALID = {
  name: "Bright Dental",
  defaultOwner: "Sara Khan",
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
  repository: InMemoryClientRepository,
  overrides: Partial<Parameters<typeof handleCreateClient>[1]> = {},
) {
  return handleCreateClient(repository, {
    body: VALID,
    cookieHeader: cookieFor("operator"),
    sessionSecret: SECRET,
    nowSeconds: NOW_SECONDS + 60,
    nowMs: NOW_MS,
    ...overrides,
  });
}

describe("client locations API", () => {
  it("creates a client scoped to the session agency with a name derived id", async () => {
    const repository = new InMemoryClientRepository();
    const result = await create(repository);
    expect(result.status).toBe(201);
    if (!result.body.ok || !("client" in result.body)) throw new Error("expected client");
    expect(result.body.client).toMatchObject({
      id: "client-bright-dental",
      agencyId: "agency-a",
      name: "Bright Dental",
      slaMinutes: 5,
      createdAt: NOW_MS,
    });
    expect(await repository.list("agency-a")).toHaveLength(1);
    expect(await repository.list("agency-b")).toHaveLength(0);
  });

  it("rejects a duplicate name in the same agency, case insensitively", async () => {
    const repository = new InMemoryClientRepository();
    await create(repository);
    const duplicate = await create(repository, { body: { ...VALID, name: "bright dental" } });
    expect(duplicate.status).toBe(409);
    if (duplicate.body.ok) throw new Error("expected error");
    expect(duplicate.body.error.code).toBe("client_exists");
  });

  it("allows the same client name in a different agency and keeps lists separate", async () => {
    const repository = new InMemoryClientRepository();
    await create(repository);
    const other = await create(repository, { cookieHeader: cookieFor("operator", "agency-b") });
    expect(other.status).toBe(201);
    const listA = await handleListClients(repository, {
      cookieHeader: cookieFor("operator"),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
    });
    expect(listA.status).toBe(200);
    if (!listA.body.ok || !("clients" in listA.body)) throw new Error("expected clients");
    expect(listA.body.clients).toHaveLength(1);
    expect(listA.body.clients[0]?.agencyId).toBe("agency-a");
  });

  it("fails closed without a session, for client viewers and without a secret", async () => {
    const repository = new InMemoryClientRepository();
    expect((await create(repository, { cookieHeader: null })).status).toBe(401);
    expect((await create(repository, { cookieHeader: cookieFor("client_viewer") })).status).toBe(403);
    expect((await create(repository, { sessionSecret: undefined })).status).toBe(503);
    const list = await handleListClients(repository, {
      cookieHeader: cookieFor("client_viewer"),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
    });
    expect(list.status).toBe(403);
  });

  it("rejects spoofed tenant fields and invalid values", async () => {
    const repository = new InMemoryClientRepository();
    expect((await create(repository, { body: { ...VALID, agencyId: "agency-b" } })).status).toBe(400);
    expect((await create(repository, { body: { ...VALID, id: "client-x" } })).status).toBe(400);
    expect((await create(repository, { body: { ...VALID, name: "  " } })).status).toBe(400);
    expect((await create(repository, { body: { ...VALID, slaMinutes: 0 } })).status).toBe(400);
    expect((await create(repository, { body: { ...VALID, slaMinutes: 1441 } })).status).toBe(400);
    expect((await create(repository, { body: { ...VALID, name: "Bad\u0007Name" } })).status).toBe(400);
    expect(await repository.list("agency-a")).toHaveLength(0);
  });

  it("rate limits repeated client creation", async () => {
    const repository = new InMemoryClientRepository();
    const limiter = new FixedWindowRateLimiter(1, 60_000);
    expect((await create(repository, { rateLimiter: limiter })).status).toBe(201);
    const limited = await create(repository, {
      body: { ...VALID, name: "North Roofing" },
      rateLimiter: limiter,
    });
    expect(limited.status).toBe(429);
    expect(limited.retryAfterSeconds).toBeGreaterThan(0);
  });
});

describe("client locations panel logic", () => {
  const client = {
    id: "client-bright-dental",
    agencyId: "agency-a",
    name: "Bright Dental",
    defaultOwner: "Sara Khan",
    escalationTarget: "Practice Manager",
    slaMinutes: 5,
    createdAt: NOW_MS,
  };

  it("parses a valid list and rejects malformed payloads whole", () => {
    expect(parseClientsBody({ ok: true, clients: [client] })).toEqual([client]);
    expect(parseClientsBody({ ok: true, clients: [{ ...client, slaMinutes: 0 }] })).toBeNull();
    expect(parseClientsBody({ ok: true, clients: [{ ...client, name: "" }] })).toBeNull();
    expect(parseClientsBody({ ok: false, clients: [client] })).toBeNull();
    expect(parseCreatedClient({ ok: true, client })).toEqual(client);
    expect(parseCreatedClient({ ok: true, client: null })).toBeNull();
  });

  it("validates the form and applies a created client sorted by name", () => {
    expect(
      validateClientForm({
        name: " Bright Dental ",
        defaultOwner: "Sara Khan",
        escalationTarget: "Practice Manager",
        slaMinutes: "5",
      }),
    ).toEqual({ ok: true, payload: VALID });
    const invalid = validateClientForm({
      name: "",
      defaultOwner: "Sara Khan",
      escalationTarget: "Practice Manager",
      slaMinutes: "0",
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.errors.name).toBeTruthy();
      expect(invalid.errors.slaMinutes).toBeTruthy();
    }
    const applied = applyCreatedClient(
      [{ ...client, id: "client-north-roofing", name: "North Roofing" }],
      client,
    );
    expect(applied.map((entry) => entry.name)).toEqual(["Bright Dental", "North Roofing"]);
  });

  it("maps failures to plain copy", () => {
    expect(clientErrorMessage(409, "client_exists")).toContain("already exists");
    expect(clientErrorMessage(401, null)).toContain("Sign in again");
    expect(clientErrorMessage(0, null)).toContain("could not be saved");
  });
});
