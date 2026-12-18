import { describe, expect, it } from "vitest";
import {
  configuredUsers,
  handleLogin,
  handleLogout,
  handleMe,
  type ConfiguredUser,
} from "../src/server/login";
import { hashPassword, verifyPassword } from "../src/server/password";
import { FixedWindowRateLimiter } from "../src/server/rate-limit";
import { SESSION_COOKIE_NAME } from "../src/server/session";

const SECRET = "test-session-secret-at-least-32-characters-long";
const NOW = 1_800_000_000;

async function makeUser(overrides: Partial<ConfiguredUser> = {}): Promise<ConfiguredUser> {
  return {
    id: "user-1",
    email: "owner@example.com",
    agencyId: "agency-1",
    role: "agency_admin",
    clientIds: [],
    passwordHash: await hashPassword("correct horse battery staple"),
    ...overrides,
  };
}

function loginInput(users: readonly ConfiguredUser[] | null, body: unknown) {
  return {
    body,
    users,
    sessionSecret: SECRET,
    rateLimiter: new FixedWindowRateLimiter(10, 15 * 60_000),
    clientAddress: "203.0.113.10",
    secureCookie: true,
    nowSeconds: NOW,
  };
}

describe("password hashing", () => {
  it("round trips and rejects wrong passwords", async () => {
    const hash = await hashPassword("s3cure passphrase");
    expect(hash.startsWith("scrypt$16384$8$1$")).toBe(true);
    await expect(verifyPassword("s3cure passphrase", hash)).resolves.toBe(true);
    await expect(verifyPassword("wrong passphrase", hash)).resolves.toBe(false);
  });

  it("rejects malformed or hostile stored hashes without throwing", async () => {
    await expect(verifyPassword("x", "not-a-hash")).resolves.toBe(false);
    await expect(
      verifyPassword("x", "scrypt$999999999$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAA"),
    ).resolves.toBe(false);
    await expect(verifyPassword("x", "scrypt$16384$8$1$AA$AA")).resolves.toBe(false);
  });
});

describe("configuredUsers", () => {
  it("returns null when unset, invalid, empty or duplicated", async () => {
    const user = await makeUser();
    expect(configuredUsers({})).toBeNull();
    expect(configuredUsers({ LEAD_RECOVERY_USERS_JSON: "not json" })).toBeNull();
    expect(configuredUsers({ LEAD_RECOVERY_USERS_JSON: "[]" })).toBeNull();
    expect(
      configuredUsers({ LEAD_RECOVERY_USERS_JSON: JSON.stringify([user, user]) }),
    ).toBeNull();
    expect(
      configuredUsers({
        LEAD_RECOVERY_USERS_JSON: JSON.stringify([{ ...user, role: "client_viewer" }]),
      }),
    ).toBeNull();
  });

  it("parses valid users and normalises email case", async () => {
    const user = await makeUser({ email: "Owner@Example.com" });
    const users = configuredUsers({
      LEAD_RECOVERY_USERS_JSON: JSON.stringify([user]),
    });
    expect(users).toHaveLength(1);
    expect(users?.[0]?.email).toBe("owner@example.com");
  });
});

describe("handleLogin", () => {
  it("issues a session cookie for correct credentials", async () => {
    const user = await makeUser();
    const result = await handleLogin(
      loginInput([user], { email: "OWNER@example.com", password: "correct horse battery staple" }),
    );
    expect(result.status).toBe(200);
    expect(result.setCookie).toContain(`${SESSION_COOKIE_NAME}=v1.`);
    expect(result.setCookie).toContain("HttpOnly");
    expect(result.setCookie).toContain("Secure");
    expect(JSON.stringify(result.body)).not.toContain("passwordHash");

    const me = handleMe({
      cookieHeader: result.setCookie?.split(";")[0] ?? null,
      sessionSecret: SECRET,
      nowSeconds: NOW + 60,
    });
    expect(me.status).toBe(200);
    if (me.body.ok) {
      expect(me.body.user.agencyId).toBe("agency-1");
      expect(me.body.user.role).toBe("agency_admin");
    }
  });

  it("returns the same generic failure for wrong password and unknown email", async () => {
    const user = await makeUser();
    const wrong = await handleLogin(
      loginInput([user], { email: "owner@example.com", password: "wrong password" }),
    );
    const unknown = await handleLogin(
      loginInput([user], { email: "nobody@example.com", password: "wrong password" }),
    );
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(unknown.body).toEqual(wrong.body);
    expect(wrong.setCookie).toBeUndefined();
  });

  it("fails closed with 503 when auth is not configured", async () => {
    const noUsers = await handleLogin(
      loginInput(null, { email: "owner@example.com", password: "whatever" }),
    );
    expect(noUsers.status).toBe(503);
    const user = await makeUser();
    const noSecret = await handleLogin({
      ...loginInput([user], { email: "owner@example.com", password: "whatever" }),
      sessionSecret: undefined,
    });
    expect(noSecret.status).toBe(503);
  });

  it("rejects malformed bodies including spoofed role fields", async () => {
    const user = await makeUser();
    const spoofed = await handleLogin(
      loginInput([user], {
        email: "owner@example.com",
        password: "correct horse battery staple",
        role: "agency_admin",
      }),
    );
    expect(spoofed.status).toBe(400);
    const missing = await handleLogin(loginInput([user], { email: "owner@example.com" }));
    expect(missing.status).toBe(400);
  });

  it("rate limits repeated attempts for the same address and email", async () => {
    const user = await makeUser();
    const limiter = new FixedWindowRateLimiter(2, 15 * 60_000);
    const attempt = () =>
      handleLogin({
        ...loginInput([user], { email: "owner@example.com", password: "wrong password" }),
        rateLimiter: limiter,
      });
    expect((await attempt()).status).toBe(401);
    expect((await attempt()).status).toBe(401);
    const limited = await attempt();
    expect(limited.status).toBe(429);
    expect(limited.retryAfterSeconds).toBeGreaterThan(0);
  });
});

describe("logout and me", () => {
  it("logout clears the cookie", () => {
    const result = handleLogout(true);
    expect(result.status).toBe(200);
    expect(result.setCookie).toContain("Max-Age=0");
    expect(result.setCookie).toContain("HttpOnly");
  });

  it("me requires a valid session", () => {
    expect(handleMe({ cookieHeader: null, sessionSecret: SECRET }).status).toBe(401);
    expect(handleMe({ cookieHeader: null, sessionSecret: undefined }).status).toBe(503);
  });
});
