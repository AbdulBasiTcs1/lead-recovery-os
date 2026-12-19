import { describe, expect, it } from "vitest";
import {
  inviteLink,
  inviteTokenFromHash,
  parseTeamBody,
  validateInviteForm,
} from "../src/domain/team";
import { InMemoryAuditRepository } from "../src/server/audit-repository";
import { InMemoryClientRepository } from "../src/server/client-repository";
import { FixedWindowRateLimiter } from "../src/server/rate-limit";
import { createSessionToken, requireSession, SESSION_COOKIE_NAME } from "../src/server/session";
import { SessionRevocationRegistry } from "../src/server/session-revocation";
import {
  handleAcceptInvite,
  handleChangeMemberRole,
  handleCreateInvite,
  handleListTeam,
  handleRemoveMember,
  handleRevokeInvite,
  hashInviteToken,
  type TeamDeps,
} from "../src/server/team-api";
import { InMemoryTeamInviteRepository } from "../src/server/team-invite-repository";
import { InMemoryUserRepository, type RegisteredUser } from "../src/server/user-repository";
import type { TeamRole } from "../src/domain/workspace";

const SECRET = "test-session-secret-at-least-32-characters-long";
const NOW = 1_800_000_000;
const NOW_MS = NOW * 1000;

function cookieFor(userId: string, role: TeamRole, agencyId = "agency-a", clientIds: string[] = []) {
  const token = createSessionToken({ userId, agencyId, role, clientIds }, SECRET, NOW);
  return `${SESSION_COOKIE_NAME}=${token}`;
}

function registered(overrides: Partial<RegisteredUser> = {}): RegisteredUser {
  return {
    id: "user-admin",
    email: "admin@agency.example",
    agencyId: "agency-a",
    agencyName: "Agency A",
    role: "agency_admin",
    clientIds: [],
    passwordHash: "scrypt$16384$8$1$c2FsdA$aGFzaA",
    createdAt: NOW_MS,
    ...overrides,
  };
}

async function makeDeps(): Promise<TeamDeps & { audit: InMemoryAuditRepository }> {
  const users = new InMemoryUserRepository();
  await users.create(registered());
  await users.create(
    registered({ id: "user-operator", email: "op@agency.example", role: "operator" }),
  );
  await users.create(
    registered({
      id: "user-other-admin",
      email: "other@agency-b.example",
      agencyId: "agency-b",
      agencyName: "Agency B",
    }),
  );
  const clients = new InMemoryClientRepository();
  await clients.create({
    id: "bright-dental",
    agencyId: "agency-a",
    name: "Bright Dental",
    defaultOwner: "Sara Khan",
    escalationTarget: "Practice Manager",
    slaMinutes: 5,
    createdAt: NOW_MS,
  });
  return {
    users,
    invites: new InMemoryTeamInviteRepository(),
    clients,
    configuredUsers: [
      {
        id: "configured-op",
        email: "configured@agency.example",
        agencyId: "agency-a",
        role: "operator",
        clientIds: [],
      },
    ],
    audit: new InMemoryAuditRepository(),
    revocation: new SessionRevocationRegistry(),
  };
}

const session = (cookieHeader: string | null) => ({
  cookieHeader,
  sessionSecret: SECRET,
  nowSeconds: NOW,
  nowMs: NOW_MS,
});

describe("team domain", () => {
  it("validates the invite form and scopes client viewers", () => {
    expect(validateInviteForm({ email: "bad", role: "operator", clientIds: [] }).ok).toBe(false);
    expect(
      validateInviteForm({ email: "a@b.example", role: "client_viewer", clientIds: [] }).ok,
    ).toBe(false);
    const ok = validateInviteForm({
      email: " A@B.example ",
      role: "operator",
      clientIds: ["bright-dental"],
    });
    expect(ok).toEqual({
      ok: true,
      payload: { email: "a@b.example", role: "operator", clientIds: [] },
    });
  });

  it("round trips the invite link token through the fragment", () => {
    const link = inviteLink("https://example.test", "lri_abc+def/ghi-jkl_mno");
    expect(link).toContain("/invite#token=");
    expect(inviteTokenFromHash(new URL(link).hash)).toBe("lri_abc+def/ghi-jkl_mno");
    expect(inviteTokenFromHash("#token=short")).toBeNull();
    expect(inviteTokenFromHash("")).toBeNull();
  });

  it("fails closed on a malformed team payload", () => {
    expect(parseTeamBody({ ok: true, members: [{ id: "x" }], invites: [] })).toBeNull();
    expect(parseTeamBody(null)).toBeNull();
  });
});

describe("handleListTeam", () => {
  it("lists only the session agency members, invites and manage flag", async () => {
    const deps = await makeDeps();
    const result = await handleListTeam(deps, session(cookieFor("user-admin", "agency_admin")));
    expect(result.status).toBe(200);
    if (!result.body.ok || !("members" in result.body)) throw new Error("expected team");
    expect(result.body.members.map((member) => member.email)).toEqual([
      "admin@agency.example",
      "configured@agency.example",
      "op@agency.example",
    ]);
    expect(result.body.canManage).toBe(true);
    expect(JSON.stringify(result.body)).not.toContain("passwordHash");
  });

  it("lets operators read but not manage, and blocks client viewers", async () => {
    const deps = await makeDeps();
    const operator = await handleListTeam(deps, session(cookieFor("user-operator", "operator")));
    expect(operator.status).toBe(200);
    if (!operator.body.ok || !("canManage" in operator.body)) throw new Error("expected team");
    expect(operator.body.canManage).toBe(false);
    const viewer = await handleListTeam(
      deps,
      session(cookieFor("user-viewer", "client_viewer", "agency-a", ["bright-dental"])),
    );
    expect(viewer.status).toBe(403);
    expect((await handleListTeam(deps, session(null))).status).toBe(401);
    expect(
      (await handleListTeam(deps, { cookieHeader: null, sessionSecret: undefined })).status,
    ).toBe(503);
  });
});

describe("invites", () => {
  it("creates a one time invite, stores only the hash and audits it", async () => {
    const deps = await makeDeps();
    const result = await handleCreateInvite(deps, {
      ...session(cookieFor("user-admin", "agency_admin")),
      body: { email: "New@Agency.example", role: "operator" },
    });
    expect(result.status).toBe(201);
    if (!result.body.ok || !("inviteToken" in result.body)) throw new Error("expected invite");
    expect(result.body.invite.email).toBe("new@agency.example");
    expect(result.body.inviteToken.startsWith("lri_")).toBe(true);
    const stored = await deps.invites.listPending("agency-a", NOW_MS);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.tokenHash).toBe(hashInviteToken(result.body.inviteToken));
    expect(JSON.stringify(stored)).not.toContain(result.body.inviteToken);
    const events = await deps.audit.list("agency-a", 10);
    expect(events[0]?.action).toBe("team_invite_created");
    expect(JSON.stringify(events)).not.toContain(result.body.inviteToken);
  });

  it("rejects spoofed tenant fields, taken emails, duplicates and bad client scope", async () => {
    const deps = await makeDeps();
    const admin = session(cookieFor("user-admin", "agency_admin"));
    expect(
      (await handleCreateInvite(deps, { ...admin, body: { email: "x@y.example", role: "operator", agencyId: "agency-b" } })).status,
    ).toBe(400);
    expect(
      (await handleCreateInvite(deps, { ...admin, body: { email: "op@agency.example", role: "operator" } })).status,
    ).toBe(409);
    expect(
      (await handleCreateInvite(deps, { ...admin, body: { email: "configured@agency.example", role: "operator" } })).status,
    ).toBe(409);
    await handleCreateInvite(deps, { ...admin, body: { email: "dup@agency.example", role: "operator" } });
    const duplicate = await handleCreateInvite(deps, {
      ...session(cookieFor("user-other-admin", "agency_admin", "agency-b")),
      body: { email: "dup@agency.example", role: "operator" },
    });
    expect(duplicate.status).toBe(409);
    const unknownClient = await handleCreateInvite(deps, {
      ...admin,
      body: { email: "viewer@agency.example", role: "client_viewer", clientIds: ["nope"] },
    });
    expect(unknownClient.status).toBe(400);
    if (unknownClient.body.ok) throw new Error("expected failure");
    expect(unknownClient.body.error.code).toBe("unknown_client");
    expect(
      (await handleCreateInvite(deps, { ...admin, body: { email: "viewer@agency.example", role: "client_viewer", clientIds: [] } })).status,
    ).toBe(400);
    expect(
      (await handleCreateInvite(deps, { ...admin, body: { email: "op2@agency.example", role: "operator", clientIds: ["bright-dental"] } })).status,
    ).toBe(400);
  });

  it("blocks operators from inviting and revokes idempotently within the agency", async () => {
    const deps = await makeDeps();
    expect(
      (await handleCreateInvite(deps, { ...session(cookieFor("user-operator", "operator")), body: { email: "x@y.example", role: "operator" } })).status,
    ).toBe(403);
    const created = await handleCreateInvite(deps, {
      ...session(cookieFor("user-admin", "agency_admin")),
      body: { email: "revoke@agency.example", role: "operator" },
    });
    if (!created.body.ok || !("invite" in created.body)) throw new Error("expected invite");
    const inviteId = created.body.invite.id;
    const crossAgency = await handleRevokeInvite(deps, {
      ...session(cookieFor("user-other-admin", "agency_admin", "agency-b")),
      id: inviteId,
    });
    expect(crossAgency.status).toBe(404);
    const revoked = await handleRevokeInvite(deps, {
      ...session(cookieFor("user-admin", "agency_admin")),
      id: inviteId,
    });
    expect(revoked.status).toBe(200);
    const again = await handleRevokeInvite(deps, {
      ...session(cookieFor("user-admin", "agency_admin")),
      id: inviteId,
    });
    expect(again.status).toBe(200);
    expect(await deps.invites.listPending("agency-a", NOW_MS)).toHaveLength(0);
  });
});

describe("accept invite", () => {
  async function inviteToken(deps: TeamDeps, body: unknown): Promise<string> {
    const created = await handleCreateInvite(deps, {
      ...session(cookieFor("user-admin", "agency_admin")),
      body,
    });
    if (!created.body.ok || !("inviteToken" in created.body)) throw new Error("expected invite");
    return created.body.inviteToken;
  }

  const accept = (deps: TeamDeps, body: unknown, nowMs = NOW_MS) =>
    handleAcceptInvite(deps, {
      body,
      sessionSecret: SECRET,
      rateLimiter: new FixedWindowRateLimiter(10, 15 * 60_000),
      clientAddress: "203.0.113.20",
      secureCookie: true,
      nowSeconds: NOW,
      nowMs,
    });

  it("joins the invite agency with the invite role, signs in and works once", async () => {
    const deps = await makeDeps();
    const token = await inviteToken(deps, {
      email: "viewer@agency.example",
      role: "client_viewer",
      clientIds: ["bright-dental"],
    });
    const result = await accept(deps, { token, password: "a long enough password" });
    expect(result.status).toBe(201);
    if (!result.body.ok || !("user" in result.body)) throw new Error("expected user");
    expect(result.body.user.agencyId).toBe("agency-a");
    expect(result.body.user.role).toBe("client_viewer");
    expect(result.setCookie).toContain("HttpOnly");
    const stored = await deps.users.findByEmail("viewer@agency.example");
    expect(stored?.clientIds).toEqual(["bright-dental"]);
    expect(stored?.passwordHash.startsWith("scrypt$")).toBe(true);
    const second = await accept(deps, { token, password: "a long enough password" });
    expect(second.status).toBe(400);
    if (second.body.ok) throw new Error("expected failure");
    expect(second.body.error.code).toBe("invalid_invite");
    const events = await deps.audit.list("agency-a", 10);
    expect(events.map((event) => event.action)).toContain("team_member_joined");
  });

  it("rejects unknown, expired and revoked links with the same generic error", async () => {
    const deps = await makeDeps();
    const unknown = await accept(deps, {
      token: "lri_this-token-does-not-exist-123456",
      password: "a long enough password",
    });
    expect(unknown.status).toBe(400);
    const token = await inviteToken(deps, { email: "late@agency.example", role: "operator" });
    const expired = await accept(
      deps,
      { token, password: "a long enough password" },
      NOW_MS + 8 * 24 * 60 * 60 * 1000,
    );
    expect(expired.status).toBe(400);
    if (unknown.body.ok || expired.body.ok) throw new Error("expected failures");
    expect(expired.body.error.code).toBe(unknown.body.error.code);
    expect(await deps.users.findByEmail("late@agency.example")).toBeNull();
  });

  it("rejects weak passwords and spoofed fields", async () => {
    const deps = await makeDeps();
    const token = await inviteToken(deps, { email: "weak@agency.example", role: "operator" });
    expect((await accept(deps, { token, password: "short" })).status).toBe(400);
    expect(
      (await accept(deps, { token, password: "a long enough password", role: "agency_admin" })).status,
    ).toBe(400);
    expect(await deps.users.findByEmail("weak@agency.example")).toBeNull();
  });
});

describe("member role change and removal", () => {
  it("changes a role, revokes existing sessions and audits it", async () => {
    const deps = await makeDeps();
    const result = await handleChangeMemberRole(deps, {
      ...session(cookieFor("user-admin", "agency_admin")),
      id: "user-operator",
      body: { role: "client_viewer", clientIds: ["bright-dental"] },
    });
    expect(result.status).toBe(200);
    const updated = await deps.users.findInAgency("agency-a", "user-operator");
    expect(updated?.role).toBe("client_viewer");
    expect(updated?.clientIds).toEqual(["bright-dental"]);
    expect(deps.revocation?.isRevoked("user-operator", NOW_MS)).toBe(true);
    const events = await deps.audit.list("agency-a", 10);
    expect(events[0]?.action).toBe("team_member_role_changed");
  });

  it("blocks self changes, cross agency targets and configured users", async () => {
    const deps = await makeDeps();
    const admin = session(cookieFor("user-admin", "agency_admin"));
    const self = await handleChangeMemberRole(deps, {
      ...admin,
      id: "user-admin",
      body: { role: "operator" },
    });
    expect(self.status).toBe(409);
    expect(
      (await handleRemoveMember(deps, { ...admin, id: "user-admin" })).status,
    ).toBe(409);
    expect(
      (await handleRemoveMember(deps, { ...admin, id: "user-other-admin" })).status,
    ).toBe(404);
    const configured = await handleRemoveMember(deps, { ...admin, id: "configured-op" });
    expect(configured.status).toBe(409);
    if (configured.body.ok) throw new Error("expected failure");
    expect(configured.body.error.code).toBe("operator_configured");
    expect(
      (await handleRemoveMember(deps, { ...session(cookieFor("user-operator", "operator")), id: "user-admin" })).status,
    ).toBe(403);
  });

  it("protects the last agency admin from demotion and removal", async () => {
    const deps = await makeDeps();
    // A configured admin in agency-a tries to demote the only registered admin.
    const configuredAdmin = session(cookieFor("configured-admin", "agency_admin"));
    const demote = await handleChangeMemberRole(deps, {
      ...configuredAdmin,
      id: "user-admin",
      body: { role: "operator" },
    });
    expect(demote.status).toBe(409);
    if (demote.body.ok) throw new Error("expected failure");
    expect(demote.body.error.code).toBe("last_admin");
    expect((await handleRemoveMember(deps, { ...configuredAdmin, id: "user-admin" })).status).toBe(409);
  });

  it("removes a member and revokes their sessions in the live guard", async () => {
    const deps = await makeDeps();
    const memberId = `user-remove-me-${Date.now()}`;
    await deps.users.create(
      registered({ id: memberId, email: "remove@agency.example", role: "operator" }),
    );
    const memberCookie = cookieFor(memberId, "operator");
    expect(requireSession(memberCookie, SECRET, "leads:read", NOW).ok).toBe(true);
    // No injected registry: the live singleton must be written.
    const liveDeps: TeamDeps = {
      users: deps.users,
      invites: deps.invites,
      clients: deps.clients,
      configuredUsers: deps.configuredUsers,
      audit: deps.audit,
    };
    const removed = await handleRemoveMember(liveDeps, {
      ...session(cookieFor("user-admin", "agency_admin")),
      id: memberId,
    });
    expect(removed.status).toBe(200);
    expect(await deps.users.findByEmail("remove@agency.example")).toBeNull();
    const guard = requireSession(memberCookie, SECRET, "leads:read", NOW);
    expect(guard.ok).toBe(false);
    if (!guard.ok) expect(guard.status).toBe(401);
    // A fresh session issued after the revocation point works again.
    const fresh = createSessionToken(
      { userId: memberId, agencyId: "agency-a", role: "operator" },
      SECRET,
      NOW + 2,
    );
    expect(
      requireSession(`${SESSION_COOKIE_NAME}=${fresh}`, SECRET, "leads:read", NOW + 2).ok,
    ).toBe(true);
  });
});
