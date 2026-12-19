/**
 * Live agency audit log: who did what in one agency workspace.
 *
 * Events are recorded on the server after a signed in action, a webhook
 * lead intake, or an escalation sweep alert or escalation. The agency
 * id always comes from the verified session or server side routing,
 * never from a client payload. Key material is never recorded: a lead
 * source event carries the short key prefix at most. Events live in
 * memory today and reset on server restart, like the rest of the live
 * data, and the panel says so honestly.
 */

export const AUDIT_ACTIONS = [
  "lead_created_manual",
  "lead_created_webhook",
  "lead_status_changed",
  "sweep_alert_queued",
  "lead_escalated",
  "client_created",
  "lead_source_created",
  "lead_source_revoked",
  "template_created",
  "template_deleted",
  "recovery_rule_created",
  "recovery_rule_deleted",
  "workspace_created",
  "team_invite_created",
  "team_invite_revoked",
  "team_member_joined",
  "team_member_removed",
  "team_member_role_changed",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const AUDIT_SUBJECT_TYPES = [
  "lead",
  "client",
  "lead_source",
  "template",
  "recovery_rule",
  "agency",
  "team_member",
] as const;

export type AuditSubjectType = (typeof AUDIT_SUBJECT_TYPES)[number];

export interface AgencyAuditEvent {
  readonly id: string;
  readonly agencyId: string;
  readonly action: AuditAction;
  /** Signed in user id from the session, or null for webhook and sweep. */
  readonly actorUserId: string | null;
  /** Signed in role from the session, or null for webhook and sweep. */
  readonly actorRole: string | null;
  /** Display actor: user id and role, or "webhook" or "system sweep". */
  readonly actorLabel: string;
  readonly subjectType: AuditSubjectType;
  readonly subjectId: string;
  readonly subjectLabel: string;
  readonly detail: string;
  readonly createdAt: number;
}

const ACTION_LABELS: Readonly<Record<AuditAction, string>> = {
  lead_created_manual: "Lead added manually",
  lead_created_webhook: "Lead received by webhook",
  lead_status_changed: "Lead status changed",
  sweep_alert_queued: "Owner alert queued",
  lead_escalated: "Lead escalated",
  client_created: "Client location added",
  lead_source_created: "Lead source created",
  lead_source_revoked: "Lead source key revoked",
  template_created: "Message template added",
  template_deleted: "Message template deleted",
  recovery_rule_created: "Recovery rule added",
  recovery_rule_deleted: "Recovery rule deleted",
  workspace_created: "Workspace created",
  team_invite_created: "Team invite created",
  team_invite_revoked: "Team invite revoked",
  team_member_joined: "Team member joined",
  team_member_removed: "Team member removed",
  team_member_role_changed: "Team member role changed",
};

export function auditActionLabel(action: AuditAction): string {
  return ACTION_LABELS[action];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const NO_CONTROL_CHARACTERS = /^[^\u0000-\u001f\u007f]*$/;

function isBoundedText(value: unknown, max: number): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= max &&
    NO_CONTROL_CHARACTERS.test(value)
  );
}

function parseEvent(value: unknown): AgencyAuditEvent | null {
  if (!isRecord(value)) return null;
  const {
    id,
    agencyId,
    action,
    actorUserId,
    actorRole,
    actorLabel,
    subjectType,
    subjectId,
    subjectLabel,
    detail,
    createdAt,
  } = value;
  if (
    !isBoundedText(id, 200) ||
    !isBoundedText(agencyId, 200) ||
    typeof action !== "string" ||
    !(AUDIT_ACTIONS as readonly string[]).includes(action) ||
    (actorUserId !== null && !isBoundedText(actorUserId, 200)) ||
    (actorRole !== null && !isBoundedText(actorRole, 64)) ||
    !isBoundedText(actorLabel, 200) ||
    typeof subjectType !== "string" ||
    !(AUDIT_SUBJECT_TYPES as readonly string[]).includes(subjectType) ||
    !isBoundedText(subjectId, 200) ||
    !isBoundedText(subjectLabel, 300) ||
    !isBoundedText(detail, 500) ||
    typeof createdAt !== "number" ||
    !Number.isFinite(createdAt) ||
    createdAt <= 0
  ) {
    return null;
  }
  return {
    id,
    agencyId,
    action: action as AuditAction,
    actorUserId: actorUserId as string | null,
    actorRole: actorRole as string | null,
    actorLabel,
    subjectType: subjectType as AuditSubjectType,
    subjectId,
    subjectLabel,
    detail,
    createdAt,
  };
}

/** Fail closed: one malformed event rejects the whole payload. */
export function parseAuditEventsBody(body: unknown): AgencyAuditEvent[] | null {
  if (!isRecord(body) || body.ok !== true || !Array.isArray(body.events)) return null;
  if (body.events.length > 200) return null;
  const events: AgencyAuditEvent[] = [];
  for (const entry of body.events) {
    const event = parseEvent(entry);
    if (event === null) return null;
    events.push(event);
  }
  return events;
}

export function auditErrorMessage(status: number): string {
  if (status === 401) return "Your session has ended. Sign in again, then retry.";
  if (status === 403) return "Your role cannot read the audit log.";
  if (status === 503) return "Sign in is not configured on this deployment yet.";
  return "The audit log could not be loaded. Check your connection, then retry.";
}
