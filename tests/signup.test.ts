import { describe, expect, it } from "vitest";
import {
  hasSignupFormErrors,
  signupErrorMessage,
  validateSignupForm,
} from "../src/domain/signup-form";
import { InMemoryAuditRepository } from "../src/server/audit-repository";
import { handleLogin } from "../src/server/login";
import { verifyPassword } from "../src/server/password";
import { FixedWindowRateLimiter } from "../src/server/rate-limit";
import { SESSION_COOKIE_NAME } from "../src/server/session";
import { agencyIdFromName, handleSignup } from "../src/server/signup";
import { InMemoryUserRepository } from "../src/server/user-repository";

const SECRET = "test-session-secret-at-least-32-characters-long";
const NOW = 1_800_000_000;
const VALID = {
  agencyName: "Bright Growth Agency",
  email: "Owner@Bright.example",
  password: "correct horse battery staple",
};

function signupInput(
  users: InMemoryUserRepository,
  body: unknown,
  overrides: Partial<Parameters<typeof handleSignup>[0]> = {},
) {
  return {
    body,
    users,
    reservedEmails: new Set<string>(),
    sessionSecret: SECRET,
    rateLimiter: new FixedWindowRateLimiter(5, 60 * 60_000),
    clientAddress: "203.0.113.10",
    secureCookie: true,
    nowSeconds: NOW,
    nowMs: NOW * 1000,
    ...overrides,
  };
}

describe("signup form validation", () => {
  it("accepts a valid form and flags each bad field", () => {
    expect(hasSignupFormErrors(validateSignupForm(VALID.agencyName, VALID.email, VALID.password))).toBe(false);
    const errors = validateSignupForm("x", "not-an-email", "short");
    expect(errors.agencyName).toBeTruthy();
    expect(errors.email).toBeTruthy();
    expect(errors.password).toContain("12");
  });

  it("maps failures to plain copy without confirming accounts", () => {
    expect(signupErrorMessage(409, "email_unavailable", null)).toContain("cannot be used");
    expect(signupErrorMessage(503, "auth_not_configured", null)).toContain("not configured");
    expect(signupErrorMessage(429, "rate_limited", 3600)).toContain("60 minutes");
  });
});

describe("agencyIdFromName", () => {
  it("slugifies and keeps the random suffix", () => {
    expect(agencyIdFromName("Bright Growth Agency!", "a1b2c3")).toBe("bright-growth-agency-a1b2c3");
    expect(agencyIdFromName("!!!", "a1b2c3")).toBe("agency-a1b2c3");
  });
});

describe("handleSignup", () => {
  it("creates an agency admin, issues a session and records audit", async () => {
    const users = new InMemoryUserRepository();
    const audit = new InMemoryAuditRepository();
    const result = await handleSignup(signupInput(users, VALID, { audit }));
    expect(result.status).toBe(201);
    if (!result.body.ok) throw new Error("expected success");
    expect(result.body.user.email).toBe("owner@bright.example");
    expect(result.body.user.role).toBe("agency_admin");
    expect(result.body.user.agencyId).toMatch(/^bright-growth-agency-[0-9a-f]{6}$/);
    expect(result.setCookie).toContain(`${SESSION_COOKIE_NAME}=`);
    expect(result.setCookie).toContain("HttpOnly");

    const stored = await users.findByEmail("owner@bright.example");
    expect(stored).not.toBeNull();
    expect(stored?.passwordHash.startsWith("scrypt$")).toBe(true);
    expect(stored?.passwordHash).not.toContain(VALID.password);
    await expect(verifyPassword(VALID.password, stored?.passwordHash ?? "")).resolves.toBe(true);

    const events = await audit.list(result.body.user.agencyId, 10);
    expect(events).toHaveLength(1);
    expect(events[0]?.action).toBe("workspace_created");
    expect(events[0]?.subjectLabel).toBe("Bright Growth Agency");
  });

  it("lets the new user sign in through the login boundary", async () => {
    const users = new InMemoryUserRepository();
    await handleSignup(signupInput(users, VALID));
    const login = await handleLogin({
      body: { email: "owner@bright.example", password: VALID.password },
      users: await users.list(),
      sessionSecret: SECRET,
      rateLimiter: new FixedWindowRateLimiter(10, 15 * 60_000),
      clientAddress: "203.0.113.10",
      secureCookie: true,
      nowSeconds: NOW,
    });
    expect(login.status).toBe(200);
  });

  it("refuses duplicate and reserved emails with the same generic 409", async () => {
    const users = new InMemoryUserRepository();
    await handleSignup(signupInput(users, VALID));
    const duplicate = await handleSignup(signupInput(users, VALID));
    expect(duplicate.status).toBe(409);
    const reserved = await handleSignup(
      signupInput(new InMemoryUserRepository(), VALID, {
        reservedEmails: new Set(["owner@bright.example"]),
      }),
    );
    expect(reserved.status).toBe(409);
    expect(reserved.body).toEqual(duplicate.body);
  });

  it("rejects spoofed tenant and role fields and weak passwords", async () => {
    const users = new InMemoryUserRepository();
    for (const body of [
      { ...VALID, agencyId: "demo-agency" },
      { ...VALID, role: "agency_admin" },
      { ...VALID, password: "short" },
      { ...VALID, agencyName: "x" },
      { ...VALID, email: "not-an-email" },
    ]) {
      const result = await handleSignup(signupInput(users, body));
      expect(result.status).toBe(400);
    }
    expect(await users.list()).toHaveLength(0);
  });

  it("fails closed without a session secret and rate limits attempts", async () => {
    const users = new InMemoryUserRepository();
    const noSecret = await handleSignup(
      signupInput(users, VALID, { sessionSecret: undefined }),
    );
    expect(noSecret.status).toBe(503);

    const limiter = new FixedWindowRateLimiter(1, 60 * 60_000);
    await handleSignup(signupInput(users, VALID, { rateLimiter: limiter }));
    const limited = await handleSignup(
      signupInput(users, { ...VALID, email: "other@bright.example" }, { rateLimiter: limiter }),
    );
    // Different email means a different bucket, so use the same email.
    expect(limited.status).toBe(201);
    const sameEmail = await handleSignup(signupInput(users, VALID, { rateLimiter: limiter }));
    expect(sameEmail.status).toBe(429);
    expect(sameEmail.retryAfterSeconds).toBeGreaterThan(0);
  });
});
