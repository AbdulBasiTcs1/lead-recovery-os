import { describe, expect, it } from "vitest";
import {
  hasLoginFormErrors,
  loginErrorMessage,
  parseApiErrorCode,
  parseSessionIdentity,
  roleLabel,
  validateLoginForm,
} from "../src/domain/login-form";

describe("login form validation", () => {
  it("accepts a normal email and password", () => {
    const errors = validateLoginForm("  owner@agency.example ", "correct horse");
    expect(errors).toEqual({});
    expect(hasLoginFormErrors(errors)).toBe(false);
  });

  it("requires both fields", () => {
    const errors = validateLoginForm("", "");
    expect(errors.email).toBeTruthy();
    expect(errors.password).toBeTruthy();
    expect(hasLoginFormErrors(errors)).toBe(true);
  });

  it("rejects malformed and oversized emails", () => {
    expect(validateLoginForm("not-an-email", "x").email).toBeTruthy();
    expect(validateLoginForm(`${"a".repeat(250)}@agency.example`, "x").email).toBeTruthy();
  });

  it("rejects oversized passwords without judging strength client side", () => {
    expect(validateLoginForm("owner@agency.example", "x".repeat(257)).password).toBeTruthy();
    expect(validateLoginForm("owner@agency.example", "short").password).toBeUndefined();
  });
});

describe("login error copy", () => {
  it("keeps credential failures generic", () => {
    const message = loginErrorMessage(401, "invalid_credentials", null);
    expect(message).toContain("Email or password is incorrect");
    expect(message).not.toContain("not found");
  });

  it("explains rate limiting with a rounded wait", () => {
    expect(loginErrorMessage(429, "rate_limited", 61)).toContain("2 minutes");
    expect(loginErrorMessage(429, "rate_limited", 30)).toContain("1 minute");
    expect(loginErrorMessage(429, "rate_limited", null)).toContain("Try again later");
  });

  it("is honest when auth is not configured", () => {
    expect(loginErrorMessage(503, "auth_not_configured", null)).toContain("not configured");
  });

  it("falls back to a generic message for unknown failures", () => {
    expect(loginErrorMessage(500, null, null)).toContain("did not complete");
    expect(loginErrorMessage(0, null, null)).toContain("did not complete");
  });
});

describe("session identity parsing", () => {
  it("parses the login success body with email", () => {
    const identity = parseSessionIdentity({
      ok: true,
      user: { id: "user-1", email: "owner@agency.example", agencyId: "agency-1", role: "agency_admin" },
    });
    expect(identity).toEqual({
      id: "user-1",
      email: "owner@agency.example",
      agencyId: "agency-1",
      role: "agency_admin",
    });
  });

  it("parses the me body without email", () => {
    const identity = parseSessionIdentity({
      ok: true,
      user: { id: "user-1", agencyId: "agency-1", role: "operator", clientIds: [] },
    });
    expect(identity?.email).toBeNull();
    expect(identity?.role).toBe("operator");
  });

  it("rejects malformed bodies so they cannot fake a signed in state", () => {
    expect(parseSessionIdentity(null)).toBeNull();
    expect(parseSessionIdentity({ ok: false })).toBeNull();
    expect(parseSessionIdentity({ ok: true, user: { id: "user-1" } })).toBeNull();
    expect(parseSessionIdentity({ ok: true, user: "user-1" })).toBeNull();
    expect(
      parseSessionIdentity({ ok: true, user: { id: "", agencyId: "a", role: "operator" } }),
    ).toBeNull();
  });

  it("extracts api error codes only from failure bodies", () => {
    expect(parseApiErrorCode({ ok: false, error: { code: "rate_limited", message: "x" } })).toBe(
      "rate_limited",
    );
    expect(parseApiErrorCode({ ok: true })).toBeNull();
    expect(parseApiErrorCode("nope")).toBeNull();
  });

  it("labels known roles and passes unknown roles through", () => {
    expect(roleLabel("agency_admin")).toBe("Agency admin");
    expect(roleLabel("client_viewer")).toBe("Client viewer");
    expect(roleLabel("custom_role")).toBe("custom_role");
  });
});
