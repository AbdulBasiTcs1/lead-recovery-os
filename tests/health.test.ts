import { describe, expect, it } from "vitest";
import { buildHealthReport } from "../src/server/health";

const NOW = new Date("2026-12-19T15:35:00.000Z");
const SECRET = "test-session-secret-with-32-plus-chars";

describe("buildHealthReport", () => {
  it("is ok when the session secret is set and nothing is misconfigured", () => {
    const report = buildHealthReport({ SESSION_SECRET: SECRET }, NOW);
    expect(report.status).toBe("ok");
    expect(report.timestamp).toBe("2026-12-19T15:35:00.000Z");
    expect(report.checks.sessionSecret.configured).toBe(true);
    expect(report.checks.operatorUsers).toEqual({
      configured: false,
      valid: false,
    });
    expect(report.checks.automaticTimerCheck).toEqual({
      enabled: true,
      intervalSeconds: 60,
      configValid: true,
    });
  });

  it("never claims readiness for real customer data today", () => {
    const report = buildHealthReport({ SESSION_SECRET: SECRET }, NOW);
    expect(report.readyForRealCustomerData).toBe(false);
    expect(report.checks.persistence).toEqual({
      mode: "in_memory",
      durable: false,
    });
    expect(report.checks.providers).toEqual({
      email: "not_connected",
      aiDrafts: "not_connected",
    });
    expect(report.warnings.join(" ")).toContain("resets on server restart");
  });

  it("is degraded without a usable session secret", () => {
    for (const env of [{}, { SESSION_SECRET: "too-short" }]) {
      const report = buildHealthReport(env, NOW);
      expect(report.status).toBe("degraded");
      expect(report.checks.sessionSecret.configured).toBe(false);
      expect(report.warnings.join(" ")).toContain("SESSION_SECRET");
    }
  });

  it("is degraded when operator users are set but invalid", () => {
    const report = buildHealthReport(
      { SESSION_SECRET: SECRET, LEAD_RECOVERY_USERS_JSON: "not-json" },
      NOW,
    );
    expect(report.status).toBe("degraded");
    expect(report.checks.operatorUsers).toEqual({
      configured: true,
      valid: false,
    });
  });

  it("is degraded when the sweep interval is misconfigured", () => {
    const report = buildHealthReport(
      { SESSION_SECRET: SECRET, LEAD_RECOVERY_SWEEP_INTERVAL_SECONDS: "5" },
      NOW,
    );
    expect(report.status).toBe("degraded");
    expect(report.checks.automaticTimerCheck.configValid).toBe(false);
    expect(report.checks.automaticTimerCheck.enabled).toBe(false);
  });

  it("reports a deliberately disabled timer check without degrading", () => {
    const report = buildHealthReport(
      { SESSION_SECRET: SECRET, LEAD_RECOVERY_SWEEP_INTERVAL_SECONDS: "off" },
      NOW,
    );
    expect(report.status).toBe("ok");
    expect(report.checks.automaticTimerCheck).toEqual({
      enabled: false,
      intervalSeconds: null,
      configValid: true,
    });
  });

  it("leaks no secret value, email or agency id", () => {
    const report = buildHealthReport(
      {
        SESSION_SECRET: SECRET,
        LEAD_RECOVERY_AGENCY_ID: "private-agency-id",
        DEMO_WEBHOOK_API_KEY: "private-webhook-key",
        LEAD_RECOVERY_USERS_JSON: JSON.stringify([
          {
            id: "user-1",
            email: "operator@example.com",
            agencyId: "private-agency-id",
            role: "agency_admin",
            clientIds: [],
            passwordHash:
              "scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
          },
        ]),
      },
      NOW,
    );
    const serialised = JSON.stringify(report);
    expect(serialised).not.toContain(SECRET);
    expect(serialised).not.toContain("operator@example.com");
    expect(serialised).not.toContain("private-agency-id");
    expect(serialised).not.toContain("private-webhook-key");
    expect(report.checks.operatorUsers).toEqual({
      configured: true,
      valid: true,
    });
  });
});
