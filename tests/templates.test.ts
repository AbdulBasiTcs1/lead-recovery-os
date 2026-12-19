import { describe, expect, it } from "vitest";
import {
  parseTemplatesBody,
  templateBodyError,
  templatePreview,
  validateTemplateForm,
} from "../src/domain/templates";
import { roleCan } from "../src/domain/workspace";
import { FixedWindowRateLimiter } from "../src/server/rate-limit";
import { createSessionToken, SESSION_COOKIE_NAME } from "../src/server/session";
import { InMemoryTemplateRepository } from "../src/server/template-repository";
import {
  handleCreateTemplate,
  handleDeleteTemplate,
  handleListTemplates,
} from "../src/server/templates-api";

const SECRET = "test-session-secret-with-enough-length-123456";
const NOW_SECONDS = 1_800_000_000;
const NOW_MS = NOW_SECONDS * 1000;

const VALID = {
  name: "Fast acknowledgement",
  channel: "sms_email",
  body: "Hi {{lead_name}}, thanks for contacting {{client_name}}. We are on it.",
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
  repository: InMemoryTemplateRepository,
  overrides: Partial<Parameters<typeof handleCreateTemplate>[1]> = {},
) {
  return handleCreateTemplate(repository, {
    body: VALID,
    cookieHeader: cookieFor("agency_admin"),
    sessionSecret: SECRET,
    nowSeconds: NOW_SECONDS + 60,
    nowMs: NOW_MS,
    createId: () => "template-1",
    ...overrides,
  });
}

describe("template body rules", () => {
  it("accepts approved facts and previews with sample facts", () => {
    expect(templateBodyError(VALID.body)).toBeNull();
    expect(templatePreview(VALID.body)).toBe(
      "Hi Emma W., thanks for contacting Bright Dental. We are on it.",
    );
  });

  it("rejects unknown facts, unbalanced braces and missing personalisation", () => {
    expect(templateBodyError("Hi {{lead_name}} at {{client_name}}, price is {{price}} now.")).toContain(
      "Only approved facts",
    );
    expect(templateBodyError("Hi {{lead_name}}, thanks for contacting {{client_name}.")).toContain(
      "placeholder braces",
    );
    expect(templateBodyError("Hello, thanks for contacting us today, we are on it.")).toContain(
      "{{lead_name}}",
    );
    expect(templatePreview("Hi {{lead_name}} at {{client_name}} {{price}}")).toBeNull();
  });

  it("validates the form and rejects a bad channel", () => {
    expect(validateTemplateForm({ ...VALID, channel: "whatsapp" }).ok).toBe(false);
    expect(validateTemplateForm(VALID).ok).toBe(true);
  });

  it("fails closed on a malformed list payload", () => {
    expect(parseTemplatesBody({ ok: true, templates: [{ id: "x" }] })).toBeNull();
    expect(parseTemplatesBody({ ok: true, templates: [] })).toEqual([]);
  });
});

describe("templates API", () => {
  it("creates a template scoped to the session agency with approval fixed on", async () => {
    const repository = new InMemoryTemplateRepository();
    const result = await create(repository);
    expect(result.status).toBe(201);
    if (!result.body.ok || !("template" in result.body)) throw new Error("expected template");
    expect(result.body.template).toMatchObject({
      id: "template-1",
      agencyId: "agency-a",
      channel: "sms_email",
      requiresApproval: true,
      createdAt: NOW_MS,
    });
    expect(await repository.list("agency-b")).toHaveLength(0);
  });

  it("only agency admins can write, operators can read, client viewers neither", async () => {
    const repository = new InMemoryTemplateRepository();
    expect(roleCan("agency_admin", "templates:write")).toBe(true);
    expect(roleCan("operator", "templates:write")).toBe(false);
    expect(roleCan("operator", "templates:read")).toBe(true);
    expect(roleCan("client_viewer", "templates:read")).toBe(false);
    expect((await create(repository, { cookieHeader: cookieFor("operator") })).status).toBe(403);
    await create(repository);
    const list = await handleListTemplates(repository, {
      cookieHeader: cookieFor("operator"),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
    });
    expect(list.status).toBe(200);
    const viewer = await handleListTemplates(repository, {
      cookieHeader: cookieFor("client_viewer"),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
    });
    expect(viewer.status).toBe(403);
    expect((await create(repository, { cookieHeader: null })).status).toBe(401);
    expect((await create(repository, { sessionSecret: undefined })).status).toBe(503);
  });

  it("rejects spoofed tenant, id and approval fields plus unknown facts", async () => {
    const repository = new InMemoryTemplateRepository();
    for (const body of [
      { ...VALID, agencyId: "agency-b" },
      { ...VALID, id: "chosen" },
      { ...VALID, requiresApproval: false },
      { ...VALID, body: "Hi {{lead_name}} at {{client_name}}, only {{price}} today." },
      { ...VALID, channel: "whatsapp" },
    ]) {
      expect((await create(repository, { body })).status).toBe(400);
    }
    expect(await repository.list("agency-a")).toHaveLength(0);
  });

  it("rejects a duplicate name in the same agency but allows it in another", async () => {
    const repository = new InMemoryTemplateRepository();
    await create(repository);
    const duplicate = await create(repository, {
      body: { ...VALID, name: "fast acknowledgement" },
      createId: () => "template-2",
    });
    expect(duplicate.status).toBe(409);
    const otherAgency = await create(repository, {
      cookieHeader: cookieFor("agency_admin", "agency-b"),
      createId: () => "template-3",
    });
    expect(otherAgency.status).toBe(201);
    const listA = await handleListTemplates(repository, {
      cookieHeader: cookieFor("agency_admin"),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
    });
    if (!listA.body.ok || !("templates" in listA.body)) throw new Error("expected list");
    expect(listA.body.templates).toHaveLength(1);
    expect(listA.body.templates[0]?.agencyId).toBe("agency-a");
  });

  it("deletes only inside the session agency, generic 404 otherwise", async () => {
    const repository = new InMemoryTemplateRepository();
    await create(repository);
    const crossTenant = await handleDeleteTemplate(repository, {
      id: "template-1",
      cookieHeader: cookieFor("agency_admin", "agency-b"),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
    });
    expect(crossTenant.status).toBe(404);
    expect(await repository.list("agency-a")).toHaveLength(1);
    const operator = await handleDeleteTemplate(repository, {
      id: "template-1",
      cookieHeader: cookieFor("operator"),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
    });
    expect(operator.status).toBe(403);
    const deleted = await handleDeleteTemplate(repository, {
      id: "template-1",
      cookieHeader: cookieFor("agency_admin"),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
    });
    expect(deleted.status).toBe(200);
    expect(await repository.list("agency-a")).toHaveLength(0);
  });

  it("rate limits template changes per agency user", async () => {
    const repository = new InMemoryTemplateRepository();
    const rateLimiter = new FixedWindowRateLimiter(1, 60_000);
    expect((await create(repository, { rateLimiter })).status).toBe(201);
    const limited = await create(repository, {
      body: { ...VALID, name: "Second" },
      createId: () => "template-2",
      rateLimiter,
    });
    expect(limited.status).toBe(429);
    expect(limited.retryAfterSeconds).toBeGreaterThan(0);
  });
});
