import { describe, expect, it } from "vitest";
import type { Lead } from "../src/domain/types";
import { InMemoryLeadRepository } from "../src/server/lead-repository";
import { handleListLeads } from "../src/server/leads-api";
import {
  clearSessionCookieHeader,
  configuredSessionSecret,
  createSessionToken,
  requireSession,
  sessionCookieHeader,
  verifySessionToken,
} from "../src/server/session";

const SECRET = "test-session-secret-with-enough-length-123456";
const NOW = 1_800_000_000;

function lead(id: string, agencyId: string, clientId: string): Lead {
  return {
    id,
    agencyId,
    clientId,
    clientName: "Bright Dental",
    leadName: "Emma W.",
    enquiry: "Teeth whitening",
    source: "website_form",
    sourceLabel: "Website form",
    channelLabel: "Email",
    owner: "Sara Khan",
    escalationTarget: "Practice Manager",
    status: "awaiting_response",
    receivedAt: NOW * 1000,
    deadlineAt: NOW * 1000 + 300_000,
    alertedAt: null,
    escalatedAt: null,
    recoverySentAt: null,
    respondedAt: null,
    bookedAt: null,
    sequenceStep: 0,
    recoveryRuleName: null,
    alertBeforeMinutes: 3,
    maxRecoveryAttempts: null,
    messageDraft: "",
    demo: true,
  };
}

describe("session tokens", () => {
  it("round trips claims through create and verify", () => {
    const token = createSessionToken(
      { userId: "user-1", agencyId: "agency-a", role: "operator" },
      SECRET,
      NOW,
    );
    const result = verifySessionToken(token, SECRET, NOW + 60);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.claims.userId).toBe("user-1");
      expect(result.claims.agencyId).toBe("agency-a");
      expect(result.claims.role).toBe("operator");
    }
  });

  it("rejects a tampered payload and a wrong secret", () => {
    const token = createSessionToken(
      { userId: "user-1", agencyId: "agency-a", role: "operator" },
      SECRET,
      NOW,
    );
    const [version, , signature] = token.split(".");
    const forgedPayload = Buffer.from(
      JSON.stringify({
        sub: "user-1",
        agencyId: "agency-b",
        role: "agency_admin",
        clientIds: [],
        iat: NOW,
        exp: NOW + 3600,
        jti: "forged",
      }),
      "utf8",
    ).toString("base64url");
    expect(verifySessionToken(`${version}.${forgedPayload}.${signature}`, SECRET, NOW).ok).toBe(false);
    expect(verifySessionToken(token, "another-secret-that-is-long-enough-123456", NOW).ok).toBe(false);
  });

  it("rejects expired, future issued and malformed tokens", () => {
    const token = createSessionToken(
      { userId: "user-1", agencyId: "agency-a", role: "operator" },
      SECRET,
      NOW,
      60,
    );
    expect(verifySessionToken(token, SECRET, NOW + 61).ok).toBe(false);
    expect(verifySessionToken(token, SECRET, NOW - 3600).ok).toBe(false);
    expect(verifySessionToken("not-a-token", SECRET, NOW).ok).toBe(false);
    expect(verifySessionToken(null, SECRET, NOW).ok).toBe(false);
    expect(verifySessionToken("", SECRET, NOW).ok).toBe(false);
  });

  it("rejects a client viewer with no client scope", () => {
    expect(() =>
      createSessionToken(
        { userId: "user-2", agencyId: "agency-a", role: "client_viewer", clientIds: [] },
        SECRET,
        NOW,
      ),
    ).not.toThrow();
    const token = createSessionToken(
      { userId: "user-2", agencyId: "agency-a", role: "client_viewer", clientIds: [] },
      SECRET,
      NOW,
    );
    expect(verifySessionToken(token, SECRET, NOW).ok).toBe(false);
  });

  it("fails closed on a short or missing secret", () => {
    expect(configuredSessionSecret({})).toBeUndefined();
    expect(configuredSessionSecret({ SESSION_SECRET: "short" })).toBeUndefined();
    expect(configuredSessionSecret({ SESSION_SECRET: SECRET })).toBe(SECRET);
    expect(() =>
      createSessionToken({ userId: "u", agencyId: "a", role: "operator" }, "short", NOW),
    ).toThrow();
  });

  it("builds HttpOnly cookie headers and clears them", () => {
    const header = sessionCookieHeader("token-value", { secure: true });
    expect(header).toContain("HttpOnly");
    expect(header).toContain("SameSite=Lax");
    expect(header).toContain("Secure");
    expect(clearSessionCookieHeader(true)).toContain("Max-Age=0");
  });
});

describe("session guard and leads API", () => {
  it("returns 503 when auth is not configured and 401 without a cookie", async () => {
    const repository = new InMemoryLeadRepository();
    const unconfigured = await handleListLeads(repository, {
      cookieHeader: null,
      sessionSecret: undefined,
      nowSeconds: NOW,
    });
    expect(unconfigured.status).toBe(503);
    const anonymous = await handleListLeads(repository, {
      cookieHeader: null,
      sessionSecret: SECRET,
      nowSeconds: NOW,
    });
    expect(anonymous.status).toBe(401);
  });

  it("returns only the session agency leads and blocks client viewers", async () => {
    const repository = new InMemoryLeadRepository();
    await repository.create(lead("lead-a", "agency-a", "client-1"), "key-a");
    await repository.create(lead("lead-b", "agency-b", "client-1"), "key-b");

    const operatorToken = createSessionToken(
      { userId: "user-1", agencyId: "agency-a", role: "operator" },
      SECRET,
      NOW,
    );
    const result = await handleListLeads(repository, {
      cookieHeader: `lead-recovery-session=${operatorToken}`,
      sessionSecret: SECRET,
      nowSeconds: NOW,
    });
    expect(result.status).toBe(200);
    if (result.body.ok) {
      expect(result.body.leads.map((item) => item.id)).toEqual(["lead-a"]);
    }

    const viewerToken = createSessionToken(
      { userId: "user-2", agencyId: "agency-a", role: "client_viewer", clientIds: ["client-1"] },
      SECRET,
      NOW,
    );
    const denied = await handleListLeads(repository, {
      cookieHeader: `lead-recovery-session=${viewerToken}`,
      sessionSecret: SECRET,
      nowSeconds: NOW,
    });
    expect(denied.status).toBe(403);
  });

  it("guard exposes the tenant context from claims only", () => {
    const token = createSessionToken(
      { userId: "user-1", agencyId: "agency-a", role: "agency_admin" },
      SECRET,
      NOW,
    );
    const guard = requireSession(
      `other=1; lead-recovery-session=${token}`,
      SECRET,
      "team:write",
      NOW,
    );
    expect(guard.ok).toBe(true);
    if (guard.ok) {
      expect(guard.context.agencyId).toBe("agency-a");
      expect(guard.context.role).toBe("agency_admin");
    }
  });
});
