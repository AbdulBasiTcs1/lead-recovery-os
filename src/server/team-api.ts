import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  MAX_SIGNUP_PASSWORD_LENGTH,
  MIN_SIGNUP_PASSWORD_LENGTH,
} from "../domain/signup-form";
import type { TeamInviteView, TeamMemberView } from "../domain/team";
import { roleCan, type TeamRole } from "../domain/workspace";
import {
  auditActorFromContext,
  recordAuditEvent,
  type AuditRepository,
} from "./audit-repository";
import type { ClientRepository } from "./client-repository";
import { hashPassword } from "./password";
import type { FixedWindowRateLimiter } from "./rate-limit";
import { createSessionToken, requireSession, sessionCookieHeader } from "./session";
import { sessionRevocation, type SessionRevocationRegistry } from "./session-revocation";
import type { TeamInvite, TeamInviteRepository } from "./team-invite-repository";
import type { RegisteredUser, UserRepository } from "./user-repository";

/**
 * Team management boundary. An agency admin invites a member by email
 * and role; because no email provider is connected yet, the invite is
 * a one time link the admin shares themselves. Only the token hash is
 * stored, the link expires in 7 days, and accepting it sets the new
 * member password and signs them in. Tenant scope always comes from
 * the session. Removing a member or changing their role revokes their
 * existing sessions at once. Operator configured users are listed read
 * only: they are managed through deployment configuration, not here.
 */

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const INVITE_TOKEN_PREFIX = "lri_";

export interface ConfiguredTeamUser {
  readonly id: string;
  readonly email: string;
  readonly agencyId: string;
  readonly role: TeamRole;
  readonly clientIds: readonly string[];
}

export interface TeamDeps {
  readonly users: UserRepository;
  readonly invites: TeamInviteRepository;
  readonly clients: ClientRepository;
  readonly configuredUsers: readonly ConfiguredTeamUser[];
  readonly audit?: AuditRepository;
  readonly revocation?: SessionRevocationRegistry;
}

export interface TeamApiResult {
  readonly status: number;
  readonly retryAfterSeconds?: number;
  readonly setCookie?: string;
  readonly body:
    | {
        readonly ok: true;
        readonly members: readonly TeamMemberView[];
        readonly invites: readonly TeamInviteView[];
        readonly currentUserId: string;
        readonly currentRole: TeamRole;
        readonly canManage: boolean;
      }
    | { readonly ok: true; readonly invite: TeamInviteView; readonly inviteToken: string }
    | { readonly ok: true; readonly invite: TeamInviteView }
    | { readonly ok: true; readonly member: TeamMemberView }
    | {
        readonly ok: true;
        readonly user: {
          readonly id: string;
          readonly email: string;
          readonly agencyId: string;
          readonly agencyName: string;
          readonly role: string;
        };
      }
    | {
        readonly ok: false;
        readonly error: {
          readonly code: string;
          readonly message: string;
          readonly details?: readonly { readonly path: string; readonly message: string }[];
        };
      };
}

function error(
  status: number,
  code: string,
  message: string,
  details?: readonly { readonly path: string; readonly message: string }[],
): TeamApiResult {
  return {
    status,
    body: {
      ok: false,
      error: details === undefined ? { code, message } : { code, message, details },
    },
  };
}

function memberView(user: RegisteredUser): TeamMemberView {
  return {
    id: user.id,
    email: user.email,
    role: user.role,
    clientIds: user.clientIds,
    source: "registered",
    createdAt: user.createdAt,
  };
}

function inviteView(invite: TeamInvite): TeamInviteView {
  return {
    id: invite.id,
    email: invite.email,
    role: invite.role,
    clientIds: invite.clientIds,
    createdAt: invite.createdAt,
    expiresAt: invite.expiresAt,
  };
}

export function hashInviteToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

interface SessionInput {
  readonly cookieHeader: string | null;
  readonly sessionSecret: string | undefined;
  readonly nowSeconds?: number;
  readonly nowMs?: number;
  readonly rateLimiter?: FixedWindowRateLimiter;
}

function checkRateLimit(
  input: SessionInput,
  agencyId: string,
  userId: string,
): TeamApiResult | null {
  if (!input.rateLimiter) return null;
  const decision = input.rateLimiter.check(
    `${agencyId}:${userId}`,
    input.nowMs ?? Date.now(),
  );
  if (decision.allowed) return null;
  return {
    ...error(429, "rate_limited", "Too many team changes. Wait, then try again."),
    retryAfterSeconds: decision.retryAfterSeconds,
  };
}

const roleSchema = z.enum(["agency_admin", "operator", "client_viewer"]);
const clientIdsSchema = z
  .array(z.string().trim().min(1).max(200).regex(/^[^\u0000-\u001f\u007f]*$/))
  .max(200)
  .default([]);

const inviteBodySchema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(254),
    role: roleSchema,
    clientIds: clientIdsSchema,
  })
  .strict();

const roleBodySchema = z
  .object({ role: roleSchema, clientIds: clientIdsSchema })
  .strict();

/**
 * Client scope rules shared by invites and role changes: a client
 * viewer needs at least one saved client location in this agency, and
 * agency wide roles carry no client scope.
 */
async function validateClientScope(
  deps: TeamDeps,
  agencyId: string,
  role: TeamRole,
  clientIds: readonly string[],
): Promise<TeamApiResult | null> {
  const unique = [...new Set(clientIds)];
  if (role !== "client_viewer") {
    return unique.length === 0
      ? null
      : error(400, "invalid_payload", "Agency wide roles do not take a client scope.");
  }
  if (unique.length === 0) {
    return error(
      400,
      "invalid_payload",
      "A client viewer needs at least one client location.",
    );
  }
  const saved = await deps.clients.list(agencyId);
  const savedIds = new Set(saved.map((client) => client.id));
  if (unique.some((clientId) => !savedIds.has(clientId))) {
    return error(
      400,
      "unknown_client",
      "Choose client locations that exist in your agency.",
    );
  }
  return null;
}

/** Team list for the session agency. Requires team:read. */
export async function handleListTeam(
  deps: TeamDeps,
  input: SessionInput,
): Promise<TeamApiResult> {
  const guard = requireSession(input.cookieHeader, input.sessionSecret, "team:read", input.nowSeconds);
  if (!guard.ok) return error(guard.status, guard.code, guard.message);
  const nowMs = input.nowMs ?? Date.now();
  const registered = await deps.users.listByAgency(guard.context.agencyId);
  const configured = deps.configuredUsers
    .filter((user) => user.agencyId === guard.context.agencyId)
    .map(
      (user): TeamMemberView => ({
        id: user.id,
        email: user.email,
        role: user.role,
        clientIds: user.clientIds,
        source: "operator_configured",
        createdAt: null,
      }),
    );
  const invites = await deps.invites.listPending(guard.context.agencyId, nowMs);
  return {
    status: 200,
    body: {
      ok: true,
      members: [...registered.map(memberView), ...configured].sort((a, b) =>
        a.email.localeCompare(b.email),
      ),
      invites: invites.map(inviteView),
      currentUserId: guard.context.userId,
      currentRole: guard.context.role,
      canManage: roleCan(guard.context.role, "team:write"),
    },
  };
}

/**
 * Create a one time invite. Requires team:write (agency admin only).
 * The plain token is returned once; only its hash is stored.
 */
export async function handleCreateInvite(
  deps: TeamDeps,
  input: SessionInput & { readonly body: unknown },
): Promise<TeamApiResult> {
  const guard = requireSession(input.cookieHeader, input.sessionSecret, "team:write", input.nowSeconds);
  if (!guard.ok) return error(guard.status, guard.code, guard.message);
  const limited = checkRateLimit(input, guard.context.agencyId, guard.context.userId);
  if (limited) return limited;

  const parsed = inviteBodySchema.safeParse(input.body);
  if (!parsed.success) {
    return error(
      400,
      "invalid_payload",
      "Invite failed validation.",
      parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
    );
  }
  const { email, role } = parsed.data;
  const clientIds = role === "client_viewer" ? [...new Set(parsed.data.clientIds)] : [];
  const scopeError = await validateClientScope(deps, guard.context.agencyId, role, parsed.data.clientIds);
  if (scopeError) return scopeError;

  if (
    (await deps.users.findByEmail(email)) !== null ||
    deps.configuredUsers.some((user) => user.email === email)
  ) {
    return error(409, "email_unavailable", "That email already has an account.");
  }

  const nowMs = input.nowMs ?? Date.now();
  const inviter = await deps.users.findInAgency(guard.context.agencyId, guard.context.userId);
  const token = `${INVITE_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  const invite: TeamInvite = {
    id: randomUUID(),
    agencyId: guard.context.agencyId,
    agencyName: inviter?.agencyName ?? guard.context.agencyId,
    email,
    role,
    clientIds,
    tokenHash: hashInviteToken(token),
    invitedByUserId: guard.context.userId,
    createdAt: nowMs,
    expiresAt: nowMs + INVITE_TTL_MS,
    status: "pending",
  };
  const created = await deps.invites.create(invite);
  if (created === null) {
    return error(409, "invite_exists", "A pending invite for that email already exists.");
  }
  await recordAuditEvent(deps.audit, {
    agencyId: guard.context.agencyId,
    action: "team_invite_created",
    ...auditActorFromContext(guard.context),
    subjectType: "team_member",
    subjectId: created.id,
    subjectLabel: created.email,
    detail: `Invite created for role ${created.role}. Link expires in 7 days and is shared by the admin; no email is sent.`,
    createdAt: nowMs,
  });
  return { status: 201, body: { ok: true, invite: inviteView(created), inviteToken: token } };
}

/** Revoke a pending invite in the session agency. Requires team:write. */
export async function handleRevokeInvite(
  deps: TeamDeps,
  input: SessionInput & { readonly id: string },
): Promise<TeamApiResult> {
  const guard = requireSession(input.cookieHeader, input.sessionSecret, "team:write", input.nowSeconds);
  if (!guard.ok) return error(guard.status, guard.code, guard.message);
  const limited = checkRateLimit(input, guard.context.agencyId, guard.context.userId);
  if (limited) return limited;

  const revoked = await deps.invites.revoke(guard.context.agencyId, input.id);
  if (revoked === null) return error(404, "invite_not_found", "Invite not found.");
  await recordAuditEvent(deps.audit, {
    agencyId: guard.context.agencyId,
    action: "team_invite_revoked",
    ...auditActorFromContext(guard.context),
    subjectType: "team_member",
    subjectId: revoked.id,
    subjectLabel: revoked.email,
    detail: "Invite revoked. Its link no longer works.",
    createdAt: input.nowMs ?? Date.now(),
  });
  return { status: 200, body: { ok: true, invite: inviteView(revoked) } };
}

async function adminCount(deps: TeamDeps, agencyId: string): Promise<number> {
  const registered = await deps.users.listByAgency(agencyId);
  return (
    registered.filter((user) => user.role === "agency_admin").length +
    deps.configuredUsers.filter(
      (user) => user.agencyId === agencyId && user.role === "agency_admin",
    ).length
  );
}

async function findManageableMember(
  deps: TeamDeps,
  agencyId: string,
  memberId: string,
): Promise<{ member: RegisteredUser } | { failure: TeamApiResult }> {
  const member = await deps.users.findInAgency(agencyId, memberId);
  if (member !== null) return { member };
  if (
    deps.configuredUsers.some(
      (user) => user.agencyId === agencyId && user.id === memberId,
    )
  ) {
    return {
      failure: error(
        409,
        "operator_configured",
        "This user is configured by the operator and cannot be changed here.",
      ),
    };
  }
  return { failure: error(404, "member_not_found", "Team member not found.") };
}

/**
 * Change a member role and client scope. Requires team:write. The
 * member existing sessions are revoked, so the new role applies at
 * their next sign in, never silently inside an old session.
 */
export async function handleChangeMemberRole(
  deps: TeamDeps,
  input: SessionInput & { readonly id: string; readonly body: unknown },
): Promise<TeamApiResult> {
  const guard = requireSession(input.cookieHeader, input.sessionSecret, "team:write", input.nowSeconds);
  if (!guard.ok) return error(guard.status, guard.code, guard.message);
  const limited = checkRateLimit(input, guard.context.agencyId, guard.context.userId);
  if (limited) return limited;

  const parsed = roleBodySchema.safeParse(input.body);
  if (!parsed.success) {
    return error(
      400,
      "invalid_payload",
      "Role change failed validation.",
      parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
    );
  }
  if (input.id === guard.context.userId) {
    return error(409, "cannot_change_self", "You cannot change your own role.");
  }
  const found = await findManageableMember(deps, guard.context.agencyId, input.id);
  if ("failure" in found) return found.failure;
  const { role } = parsed.data;
  const scopeError = await validateClientScope(deps, guard.context.agencyId, role, parsed.data.clientIds);
  if (scopeError) return scopeError;
  if (
    found.member.role === "agency_admin" &&
    role !== "agency_admin" &&
    (await adminCount(deps, guard.context.agencyId)) <= 1
  ) {
    return error(409, "last_admin", "This is the last agency admin.");
  }
  const clientIds = role === "client_viewer" ? [...new Set(parsed.data.clientIds)] : [];
  const updated = await deps.users.updateRole(guard.context.agencyId, input.id, role, clientIds);
  if (updated === null) return error(404, "member_not_found", "Team member not found.");
  (deps.revocation ?? sessionRevocation).revokeUserSessions(
    updated.id,
    input.nowMs ?? Date.now(),
  );
  await recordAuditEvent(deps.audit, {
    agencyId: guard.context.agencyId,
    action: "team_member_role_changed",
    ...auditActorFromContext(guard.context),
    subjectType: "team_member",
    subjectId: updated.id,
    subjectLabel: updated.email,
    detail: `Role changed from ${found.member.role} to ${updated.role}. Existing sessions revoked.`,
    createdAt: input.nowMs ?? Date.now(),
  });
  return { status: 200, body: { ok: true, member: memberView(updated) } };
}

/**
 * Remove a member from the agency. Requires team:write. Their account
 * is deleted and existing sessions are revoked at once.
 */
export async function handleRemoveMember(
  deps: TeamDeps,
  input: SessionInput & { readonly id: string },
): Promise<TeamApiResult> {
  const guard = requireSession(input.cookieHeader, input.sessionSecret, "team:write", input.nowSeconds);
  if (!guard.ok) return error(guard.status, guard.code, guard.message);
  const limited = checkRateLimit(input, guard.context.agencyId, guard.context.userId);
  if (limited) return limited;

  if (input.id === guard.context.userId) {
    return error(409, "cannot_change_self", "You cannot remove yourself.");
  }
  const found = await findManageableMember(deps, guard.context.agencyId, input.id);
  if ("failure" in found) return found.failure;
  if (
    found.member.role === "agency_admin" &&
    (await adminCount(deps, guard.context.agencyId)) <= 1
  ) {
    return error(409, "last_admin", "This is the last agency admin.");
  }
  const removed = await deps.users.remove(guard.context.agencyId, input.id);
  if (removed === null) return error(404, "member_not_found", "Team member not found.");
  (deps.revocation ?? sessionRevocation).revokeUserSessions(
    removed.id,
    input.nowMs ?? Date.now(),
  );
  await recordAuditEvent(deps.audit, {
    agencyId: guard.context.agencyId,
    action: "team_member_removed",
    ...auditActorFromContext(guard.context),
    subjectType: "team_member",
    subjectId: removed.id,
    subjectLabel: removed.email,
    detail: `Member removed from the agency. Existing sessions revoked.`,
    createdAt: input.nowMs ?? Date.now(),
  });
  return { status: 200, body: { ok: true, member: memberView(removed) } };
}

const acceptBodySchema = z
  .object({
    token: z.string().trim().min(20).max(200),
    password: z.string().min(MIN_SIGNUP_PASSWORD_LENGTH).max(MAX_SIGNUP_PASSWORD_LENGTH),
  })
  .strict();

/**
 * Accept a one time invite: set a password, join the invite agency
 * with the invite role and client scope, and sign in. Unknown,
 * expired, revoked and used links all return the same generic error.
 */
export async function handleAcceptInvite(
  deps: TeamDeps,
  input: {
    readonly body: unknown;
    readonly sessionSecret: string | undefined;
    readonly rateLimiter: FixedWindowRateLimiter;
    readonly clientAddress: string;
    readonly secureCookie: boolean;
    readonly nowSeconds?: number;
    readonly nowMs?: number;
  },
): Promise<TeamApiResult> {
  if (input.sessionSecret === undefined) {
    return error(503, "auth_not_configured", "Authentication is not configured on this deployment yet.");
  }
  const parsed = acceptBodySchema.safeParse(input.body);
  if (!parsed.success) {
    return error(400, "invalid_request", "A valid invite link and a password of at least 12 characters are required.");
  }
  const decision = input.rateLimiter.check(input.clientAddress, input.nowMs ?? Date.now());
  if (!decision.allowed) {
    return {
      ...error(429, "rate_limited", "Too many attempts. Try again later."),
      retryAfterSeconds: decision.retryAfterSeconds,
    };
  }
  const nowMs = input.nowMs ?? Date.now();
  // Hash before the invite lookup so a bad link costs the same work.
  const passwordHash = await hashPassword(parsed.data.password);
  const invite = await deps.invites.findPendingByTokenHash(
    hashInviteToken(parsed.data.token),
    nowMs,
  );
  if (invite === null) {
    return error(400, "invalid_invite", "This invite link is invalid, expired or already used.");
  }
  if (
    (await deps.users.findByEmail(invite.email)) !== null ||
    deps.configuredUsers.some((user) => user.email === invite.email)
  ) {
    return error(409, "email_unavailable", "That email already has an account.");
  }
  const user: RegisteredUser = {
    id: `user-${randomUUID()}`,
    email: invite.email,
    agencyId: invite.agencyId,
    agencyName: invite.agencyName,
    role: invite.role,
    clientIds: invite.clientIds,
    passwordHash,
    createdAt: nowMs,
  };
  const created = await deps.users.create(user);
  if (created === null) {
    return error(409, "email_unavailable", "That email already has an account.");
  }
  const consumed = await deps.invites.consume(invite.id, nowMs);
  if (consumed === null) {
    // Revoked or expired between lookup and join: roll the account back.
    await deps.users.remove(invite.agencyId, created.id);
    return error(400, "invalid_invite", "This invite link is invalid, expired or already used.");
  }
  await recordAuditEvent(deps.audit, {
    agencyId: created.agencyId,
    action: "team_member_joined",
    actorUserId: created.id,
    actorRole: created.role,
    actorLabel: `${created.id} (${created.role.replaceAll("_", " ")})`,
    subjectType: "team_member",
    subjectId: created.id,
    subjectLabel: created.email,
    detail: `Joined the agency through a one time invite as ${created.role}.`,
    createdAt: nowMs,
  });
  const token = createSessionToken(
    {
      userId: created.id,
      agencyId: created.agencyId,
      role: created.role,
      clientIds: created.clientIds,
    },
    input.sessionSecret,
    input.nowSeconds,
  );
  return {
    status: 201,
    body: {
      ok: true,
      user: {
        id: created.id,
        email: created.email,
        agencyId: created.agencyId,
        agencyName: created.agencyName,
        role: created.role,
      },
    },
    setCookie: sessionCookieHeader(token, { secure: input.secureCookie }),
  };
}
