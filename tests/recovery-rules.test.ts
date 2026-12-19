import { describe, expect, it } from "vitest";
import {
  parseRecoveryRulesBody,
  quietHoursLabel,
  recoveryRuleValuesError,
  validateRecoveryRuleForm,
} from "../src/domain/recovery-rules";
import { roleCan } from "../src/domain/workspace";
import { FixedWindowRateLimiter } from "../src/server/rate-limit";
import { InMemoryRuleRepository } from "../src/server/rule-repository";
import { handleCreateRule, handleDeleteRule, handleListRules } from "../src/server/rules-api";
import { createSessionToken, SESSION_COOKIE_NAME } from "../src/server/session";

const SECRET = "test-session-secret-with-enough-length-123456";
const NOW_SECONDS = 1_800_000_000;
const NOW_MS = NOW_SECONDS * 1000;

const VALID = {
  name: "Standard 5 minute response",
  slaMinutes: 5,
  alertBeforeMinutes: 3,
  escalationTarget: "Practice Manager",
  maxRecoveryAttempts: 3,
  quietHoursStart: "21:00",
  quietHoursEnd: "08:00",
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
  repository: InMemoryRuleRepository,
  overrides: Partial<Parameters<typeof handleCreateRule>[1]> = {},
) {
  return handleCreateRule(repository, {
    body: VALID,
    cookieHeader: cookieFor("agency_admin"),
    sessionSecret: SECRET,
    nowSeconds: NOW_SECONDS + 60,
    nowMs: NOW_MS,
    createId: () => "rule-1",
    ...overrides,
  });
}

describe("recovery rule values", () => {
  it("accepts a standard rule and labels quiet hours", () => {
    expect(recoveryRuleValuesError(VALID)).toBeNull();
    expect(
      quietHoursLabel({
        id: "r",
        agencyId: "agency-a",
        name: VALID.name,
        slaMinutes: 5,
        alertBeforeMinutes: 3,
        escalationTarget: "Practice Manager",
        maxRecoveryAttempts: 3,
        quietHoursStart: "21:00",
        quietHoursEnd: "08:00",
        isDefault: false,
        createdAt: NOW_MS,
      }),
    ).toBe("Quiet hours 21:00 to 08:00");
  });

  it("rejects alert at or after deadline, bad attempts and half quiet hours", () => {
    expect(recoveryRuleValuesError({ ...VALID, alertBeforeMinutes: 5 })).toContain(
      "before the deadline",
    );
    expect(recoveryRuleValuesError({ ...VALID, maxRecoveryAttempts: 0 })).toContain(
      "between 1 and 10",
    );
    expect(recoveryRuleValuesError({ ...VALID, quietHoursEnd: null })).toContain("both");
    expect(
      recoveryRuleValuesError({ ...VALID, quietHoursStart: "25:00" }),
    ).toContain("24 hour");
    expect(
      recoveryRuleValuesError({ ...VALID, quietHoursStart: "08:00", quietHoursEnd: "08:00" }),
    ).toContain("same time");
    expect(recoveryRuleValuesError({ ...VALID, slaMinutes: 0 })).toContain("1 and 1440");
  });

  it("validates the form and maps numbers", () => {
    const ok = validateRecoveryRuleForm({
      name: "Standard",
      slaMinutes: "5",
      alertBeforeMinutes: "3",
      escalationTarget: "Practice Manager",
      maxRecoveryAttempts: "3",
      quietHoursStart: "",
      quietHoursEnd: "",
      isDefault: true,
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.payload.isDefault).toBe(true);
    if (ok.ok) expect(ok.payload.quietHoursStart).toBeNull();
    const bad = validateRecoveryRuleForm({
      name: "",
      slaMinutes: "five",
      alertBeforeMinutes: "9",
      escalationTarget: "",
      maxRecoveryAttempts: "3",
      quietHoursStart: "21:00",
      quietHoursEnd: "",
      isDefault: false,
    });
    expect(bad.ok).toBe(false);
  });

  it("fails closed on a malformed list payload", () => {
    expect(parseRecoveryRulesBody({ ok: true, rules: [{ id: "x" }] })).toBeNull();
    expect(parseRecoveryRulesBody({ ok: true, rules: [] })).toEqual([]);
  });
});

describe("recovery rules API", () => {
  it("creates a rule scoped to the session agency", async () => {
    const repository = new InMemoryRuleRepository();
    const result = await create(repository);
    expect(result.status).toBe(201);
    if (!result.body.ok || !("rule" in result.body)) throw new Error("expected rule");
    expect(result.body.rule).toMatchObject({
      id: "rule-1",
      agencyId: "agency-a",
      slaMinutes: 5,
      quietHoursStart: "21:00",
      createdAt: NOW_MS,
    });
    expect(await repository.list("agency-b")).toHaveLength(0);
  });

  it("only agency admins can write, operators can read, client viewers neither", async () => {
    const repository = new InMemoryRuleRepository();
    expect(roleCan("agency_admin", "rules:write")).toBe(true);
    expect(roleCan("operator", "rules:write")).toBe(false);
    expect(roleCan("operator", "rules:read")).toBe(true);
    expect(roleCan("client_viewer", "rules:read")).toBe(false);
    expect((await create(repository, { cookieHeader: cookieFor("operator") })).status).toBe(403);
    await create(repository);
    const list = await handleListRules(repository, {
      cookieHeader: cookieFor("operator"),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
    });
    expect(list.status).toBe(200);
    const viewer = await handleListRules(repository, {
      cookieHeader: cookieFor("client_viewer"),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
    });
    expect(viewer.status).toBe(403);
    expect((await create(repository, { cookieHeader: null })).status).toBe(401);
    expect((await create(repository, { sessionSecret: undefined })).status).toBe(503);
  });

  it("rejects spoofed tenant and id fields plus invalid values", async () => {
    const repository = new InMemoryRuleRepository();
    for (const body of [
      { ...VALID, agencyId: "agency-b" },
      { ...VALID, id: "chosen" },
      { ...VALID, alertBeforeMinutes: 5 },
      { ...VALID, slaMinutes: 0 },
      { ...VALID, quietHoursEnd: null },
      { ...VALID, escalationTarget: "Bad\u0001Name" },
    ]) {
      expect((await create(repository, { body })).status).toBe(400);
    }
    expect(await repository.list("agency-a")).toHaveLength(0);
  });

  it("rejects a duplicate name in the same agency but allows it in another", async () => {
    const repository = new InMemoryRuleRepository();
    await create(repository);
    const duplicate = await create(repository, {
      body: { ...VALID, name: "standard 5 minute response" },
      createId: () => "rule-2",
    });
    expect(duplicate.status).toBe(409);
    const otherAgency = await create(repository, {
      cookieHeader: cookieFor("agency_admin", "agency-b"),
      createId: () => "rule-3",
    });
    expect(otherAgency.status).toBe(201);
    const listA = await handleListRules(repository, {
      cookieHeader: cookieFor("agency_admin"),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
    });
    if (!listA.body.ok || !("rules" in listA.body)) throw new Error("expected list");
    expect(listA.body.rules).toHaveLength(1);
    expect(listA.body.rules[0]?.agencyId).toBe("agency-a");
  });

  it("deletes only inside the session agency, generic 404 otherwise", async () => {
    const repository = new InMemoryRuleRepository();
    await create(repository);
    const crossTenant = await handleDeleteRule(repository, {
      id: "rule-1",
      cookieHeader: cookieFor("agency_admin", "agency-b"),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
    });
    expect(crossTenant.status).toBe(404);
    expect(await repository.list("agency-a")).toHaveLength(1);
    const operator = await handleDeleteRule(repository, {
      id: "rule-1",
      cookieHeader: cookieFor("operator"),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
    });
    expect(operator.status).toBe(403);
    const deleted = await handleDeleteRule(repository, {
      id: "rule-1",
      cookieHeader: cookieFor("agency_admin"),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
    });
    expect(deleted.status).toBe(200);
    expect(await repository.list("agency-a")).toHaveLength(0);
  });

  it("rate limits rule changes per agency user", async () => {
    const repository = new InMemoryRuleRepository();
    const rateLimiter = new FixedWindowRateLimiter(1, 60_000);
    expect((await create(repository, { rateLimiter })).status).toBe(201);
    const limited = await create(repository, {
      body: { ...VALID, name: "Second" },
      createId: () => "rule-2",
      rateLimiter,
    });
    expect(limited.status).toBe(429);
    expect(limited.retryAfterSeconds).toBeGreaterThan(0);
  });
});
