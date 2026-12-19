import type { TeamRole } from "./workspace";

/**
 * Team management for the signed in agency: members, their roles and
 * pending one time invites. No email provider is connected yet, so an
 * invite is a one time link the agency admin shares themselves. The
 * link token is shown once, only its hash is stored on the server, and
 * it expires. The agency id always comes from the server session,
 * never from a payload.
 */

export const TEAM_ROLES: readonly TeamRole[] = ["agency_admin", "operator", "client_viewer"];

export interface TeamMemberView {
  readonly id: string;
  readonly email: string;
  readonly role: TeamRole;
  readonly clientIds: readonly string[];
  /** Registered through signup or invite, or configured by the operator. */
  readonly source: "registered" | "operator_configured";
  readonly createdAt: number | null;
}

export interface TeamInviteView {
  readonly id: string;
  readonly email: string;
  readonly role: TeamRole;
  readonly clientIds: readonly string[];
  readonly createdAt: number;
  readonly expiresAt: number;
}

export interface TeamView {
  readonly members: readonly TeamMemberView[];
  readonly invites: readonly TeamInviteView[];
  readonly currentUserId: string;
  readonly currentRole: TeamRole;
  readonly canManage: boolean;
}

export interface CreatedInvite {
  readonly invite: TeamInviteView;
  /** One time token, returned only in the create response. */
  readonly inviteToken: string;
}

export interface InviteFormValues {
  readonly email: string;
  readonly role: TeamRole;
  readonly clientIds: readonly string[];
}

export type InviteFormResult =
  | {
      readonly ok: true;
      readonly payload: {
        readonly email: string;
        readonly role: TeamRole;
        readonly clientIds: readonly string[];
      };
    }
  | { readonly ok: false; readonly errors: Readonly<Partial<Record<"email" | "clientIds", string>>> };

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateInviteForm(values: InviteFormValues): InviteFormResult {
  const errors: Partial<Record<"email" | "clientIds", string>> = {};
  const email = values.email.trim().toLowerCase();
  if (email.length === 0) {
    errors.email = "Enter the email address to invite.";
  } else if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
    errors.email = "Enter a valid email address.";
  }
  if (values.role === "client_viewer" && values.clientIds.length === 0) {
    errors.clientIds = "Choose at least one client location this viewer may see.";
  }
  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }
  return {
    ok: true,
    payload: {
      email,
      role: values.role,
      clientIds: values.role === "client_viewer" ? [...values.clientIds] : [],
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRole(value: unknown): value is TeamRole {
  return value === "agency_admin" || value === "operator" || value === "client_viewer";
}

function parseClientIds(value: unknown): readonly string[] | null {
  if (!Array.isArray(value) || value.length > 200) return null;
  const ids: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.length === 0 || entry.length > 200) return null;
    ids.push(entry);
  }
  return ids;
}

function parseMember(value: unknown): TeamMemberView | null {
  if (!isRecord(value)) return null;
  const { id, email, role, clientIds, source, createdAt } = value;
  const parsedClientIds = parseClientIds(clientIds);
  if (
    typeof id !== "string" || id.length === 0 || id.length > 200 ||
    typeof email !== "string" || email.length === 0 || email.length > 254 ||
    !isRole(role) ||
    parsedClientIds === null ||
    (source !== "registered" && source !== "operator_configured") ||
    (createdAt !== null &&
      (typeof createdAt !== "number" || !Number.isFinite(createdAt) || createdAt <= 0))
  ) {
    return null;
  }
  return { id, email, role, clientIds: parsedClientIds, source, createdAt };
}

function parseInvite(value: unknown): TeamInviteView | null {
  if (!isRecord(value)) return null;
  const { id, email, role, clientIds, createdAt, expiresAt } = value;
  const parsedClientIds = parseClientIds(clientIds);
  if (
    typeof id !== "string" || id.length === 0 || id.length > 200 ||
    typeof email !== "string" || email.length === 0 || email.length > 254 ||
    !isRole(role) ||
    parsedClientIds === null ||
    typeof createdAt !== "number" || !Number.isFinite(createdAt) || createdAt <= 0 ||
    typeof expiresAt !== "number" || !Number.isFinite(expiresAt) || expiresAt <= createdAt
  ) {
    return null;
  }
  return { id, email, role, clientIds: parsedClientIds, createdAt, expiresAt };
}

/** Fail closed: one malformed member or invite rejects the whole payload. */
export function parseTeamBody(body: unknown): TeamView | null {
  if (!isRecord(body) || body.ok !== true) return null;
  if (!Array.isArray(body.members) || body.members.length > 500) return null;
  if (!Array.isArray(body.invites) || body.invites.length > 500) return null;
  const members: TeamMemberView[] = [];
  for (const entry of body.members) {
    const member = parseMember(entry);
    if (member === null) return null;
    members.push(member);
  }
  const invites: TeamInviteView[] = [];
  for (const entry of body.invites) {
    const invite = parseInvite(entry);
    if (invite === null) return null;
    invites.push(invite);
  }
  if (
    typeof body.currentUserId !== "string" ||
    body.currentUserId.length === 0 ||
    !isRole(body.currentRole) ||
    typeof body.canManage !== "boolean"
  ) {
    return null;
  }
  return {
    members,
    invites,
    currentUserId: body.currentUserId,
    currentRole: body.currentRole,
    canManage: body.canManage,
  };
}

/** Parses the one time invite create response. Token must be present. */
export function parseCreatedInviteBody(body: unknown): CreatedInvite | null {
  if (!isRecord(body) || body.ok !== true) return null;
  const invite = parseInvite(body.invite);
  if (invite === null) return null;
  if (
    typeof body.inviteToken !== "string" ||
    body.inviteToken.length < 20 ||
    body.inviteToken.length > 200
  ) {
    return null;
  }
  return { invite, inviteToken: body.inviteToken };
}

export function parseMemberBody(body: unknown): TeamMemberView | null {
  if (!isRecord(body) || body.ok !== true) return null;
  return parseMember(body.member);
}

export function parseInviteBody(body: unknown): TeamInviteView | null {
  if (!isRecord(body) || body.ok !== true) return null;
  return parseInvite(body.invite);
}

/** Invite link with the token in the fragment, so it stays out of server logs. */
export function inviteLink(origin: string, inviteToken: string): string {
  return `${origin}/invite#token=${encodeURIComponent(inviteToken)}`;
}

/** Reads the invite token from a location hash like `#token=...`. */
export function inviteTokenFromHash(hash: string): string | null {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const token = params.get("token");
  return token !== null && token.length >= 20 && token.length <= 200 ? token : null;
}

export function teamErrorMessage(status: number, code: string | null): string {
  if (status === 401) return "Your session has ended. Sign in again, then retry.";
  if (status === 403) return "Only an agency admin can manage the team.";
  if (code === "email_unavailable") {
    return "That email already has an account or a pending invite.";
  }
  if (code === "invite_exists") return "A pending invite for that email already exists.";
  if (code === "member_not_found" || code === "invite_not_found") {
    return "That team record was not found. Refresh the team list, then retry.";
  }
  if (code === "cannot_change_self") {
    return "You cannot change or remove your own membership. Ask another agency admin.";
  }
  if (code === "last_admin") {
    return "This is the last agency admin. Add another admin first.";
  }
  if (code === "operator_configured") {
    return "This user is configured by the operator and cannot be changed here.";
  }
  if (code === "unknown_client") {
    return "Choose client locations that exist in your agency, then retry.";
  }
  if (status === 429) return "Too many team changes. Wait a moment, then retry.";
  if (status === 503) return "Sign in is not configured on this deployment yet.";
  if (status === 400) return "Team details failed validation. Check every field, then retry.";
  return "The team change was not saved. Check your connection, then retry.";
}

export function acceptInviteErrorMessage(status: number, code: string | null): string {
  if (code === "invalid_invite") {
    return "This invite link is invalid, expired or already used. Ask your agency admin for a new one.";
  }
  if (code === "email_unavailable") {
    return "That email already has an account. Try signing in instead.";
  }
  if (status === 429) return "Too many attempts. Wait a moment, then retry.";
  if (status === 503) return "Joining a workspace is not configured on this deployment yet.";
  if (status === 400) return "Choose a password of at least 12 characters, then try again.";
  return "You were not added to the workspace. Check your connection and try again.";
}
