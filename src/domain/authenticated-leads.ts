import { canTransitionLead } from "./recovery";
import type { Lead, LeadSource, LeadStatus } from "./types";

/**
 * Pure parsing for the authenticated leads view. The server is the
 * authority for tenant scope; this parser only guarantees the browser
 * never renders a malformed payload as if it were real lead data.
 * Any malformed lead rejects the whole payload, fail closed.
 */

export type AuthenticatedLeadsState =
  | { readonly kind: "checking" }
  | { readonly kind: "signed_out" }
  | { readonly kind: "not_configured" }
  | { readonly kind: "forbidden" }
  | { readonly kind: "error" }
  | { readonly kind: "ready"; readonly leads: readonly Lead[] };

export const MAX_AUTHENTICATED_LEADS = 500;

const LEAD_STATUSES: readonly LeadStatus[] = [
  "awaiting_response",
  "replied",
  "booked",
  "lost",
  "opted_out",
];

const LEAD_SOURCES: readonly LeadSource[] = [
  "website_form",
  "missed_call",
  "instagram_dm",
  "google_ads",
  "crm_webhook",
  "manual_demo",
  "manual_entry",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" ? value : null;
}

function readRequiredString(record: Record<string, unknown>, key: string): string | null {
  const value = readString(record, key);
  return value !== null && value.length > 0 ? value : null;
}

function readFiniteNumber(record: Record<string, unknown>, key: string): number | null {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readNullableNumber(
  record: Record<string, unknown>,
  key: string,
): number | null | undefined {
  if (record[key] === null) return null;
  const value = readFiniteNumber(record, key);
  return value === null ? undefined : value;
}

function parseLead(value: unknown): Lead | null {
  if (!isRecord(value)) return null;
  const id = readRequiredString(value, "id");
  const agencyId = readRequiredString(value, "agencyId");
  const clientId = readRequiredString(value, "clientId");
  const clientName = readRequiredString(value, "clientName");
  const leadName = readRequiredString(value, "leadName");
  const enquiry = readString(value, "enquiry");
  const sourceLabel = readString(value, "sourceLabel");
  const channelLabel = readString(value, "channelLabel");
  const owner = readString(value, "owner");
  const escalationTarget = readString(value, "escalationTarget");
  const messageDraft = readString(value, "messageDraft");
  const status = LEAD_STATUSES.find((candidate) => candidate === value.status) ?? null;
  const source = LEAD_SOURCES.find((candidate) => candidate === value.source) ?? null;
  const receivedAt = readFiniteNumber(value, "receivedAt");
  const deadlineAt = readFiniteNumber(value, "deadlineAt");
  const sequenceStep = readFiniteNumber(value, "sequenceStep");
  const alertedAt = readNullableNumber(value, "alertedAt");
  const escalatedAt = readNullableNumber(value, "escalatedAt");
  const recoverySentAt = readNullableNumber(value, "recoverySentAt");
  const respondedAt = readNullableNumber(value, "respondedAt");
  const bookedAt = readNullableNumber(value, "bookedAt");
  const recoveryRuleName =
    value.recoveryRuleName === null
      ? null
      : typeof value.recoveryRuleName === "string" &&
          value.recoveryRuleName.length > 0 &&
          value.recoveryRuleName.length <= 120
        ? value.recoveryRuleName
        : undefined;
  const alertBeforeMinutes = readFiniteNumber(value, "alertBeforeMinutes");
  const maxRecoveryAttempts =
    value.maxRecoveryAttempts === null
      ? null
      : typeof value.maxRecoveryAttempts === "number" &&
          Number.isInteger(value.maxRecoveryAttempts) &&
          value.maxRecoveryAttempts >= 1 &&
          value.maxRecoveryAttempts <= 10
        ? value.maxRecoveryAttempts
        : undefined;

  if (
    id === null ||
    agencyId === null ||
    clientId === null ||
    clientName === null ||
    leadName === null ||
    enquiry === null ||
    sourceLabel === null ||
    channelLabel === null ||
    owner === null ||
    escalationTarget === null ||
    messageDraft === null ||
    status === null ||
    source === null ||
    receivedAt === null ||
    deadlineAt === null ||
    sequenceStep === null ||
    alertedAt === undefined ||
    escalatedAt === undefined ||
    recoverySentAt === undefined ||
    respondedAt === undefined ||
    bookedAt === undefined ||
    recoveryRuleName === undefined ||
    alertBeforeMinutes === null ||
    !Number.isInteger(alertBeforeMinutes) ||
    alertBeforeMinutes < 0 ||
    alertBeforeMinutes > 1439 ||
    maxRecoveryAttempts === undefined ||
    typeof value.demo !== "boolean"
  ) {
    return null;
  }

  return {
    id,
    agencyId,
    clientId,
    clientName,
    leadName,
    enquiry,
    source,
    sourceLabel,
    channelLabel,
    owner,
    escalationTarget,
    status,
    receivedAt,
    deadlineAt,
    alertedAt,
    escalatedAt,
    recoverySentAt,
    respondedAt,
    bookedAt,
    sequenceStep,
    recoveryRuleName,
    alertBeforeMinutes,
    maxRecoveryAttempts,
    messageDraft,
    demo: value.demo,
  };
}

/** Parses GET /api/leads success body. Returns null for any other shape. */
export function parseAuthenticatedLeads(body: unknown): readonly Lead[] | null {
  if (!isRecord(body) || body.ok !== true || !Array.isArray(body.leads)) {
    return null;
  }
  if (body.leads.length > MAX_AUTHENTICATED_LEADS) {
    return null;
  }
  const leads: Lead[] = [];
  for (const item of body.leads) {
    const lead = parseLead(item);
    if (lead === null) return null;
    leads.push(lead);
  }
  return sortAuthenticatedLeads(leads);
}

/** Waiting leads first by nearest deadline, then the rest by newest first. */
export function sortAuthenticatedLeads(leads: readonly Lead[]): Lead[] {
  return [...leads].sort((a, b) => {
    const aWaiting = a.status === "awaiting_response";
    const bWaiting = b.status === "awaiting_response";
    if (aWaiting !== bWaiting) return aWaiting ? -1 : 1;
    if (aWaiting) return a.deadlineAt - b.deadlineAt;
    return b.receivedAt - a.receivedAt;
  });
}

/** Maps an HTTP result from GET /api/leads to a view state. */
export function authenticatedLeadsState(
  status: number,
  body: unknown,
  errorCode: string | null,
): AuthenticatedLeadsState {
  if (status === 200) {
    const leads = parseAuthenticatedLeads(body);
    return leads === null ? { kind: "error" } : { kind: "ready", leads };
  }
  if (status === 401 || errorCode === "unauthenticated") return { kind: "signed_out" };
  if (status === 503 || errorCode === "auth_not_configured") return { kind: "not_configured" };
  if (status === 403 || errorCode === "forbidden") return { kind: "forbidden" };
  return { kind: "error" };
}

export function authenticatedLeadStatusLabel(lead: Lead, now: number): string {
  if (lead.status === "booked") return "Booked";
  if (lead.status === "replied") return "Replied";
  if (lead.status === "lost") return "Lost";
  if (lead.status === "opted_out") return "Opted out";
  return now >= lead.deadlineAt ? "Breached" : "Waiting";
}

/** Status actions an operator can take on a live lead from the queue. */
export type LeadActionStatus = "replied" | "booked" | "lost";

export interface LeadAction {
  readonly status: LeadActionStatus;
  readonly label: string;
}

const LEAD_ACTIONS: readonly LeadAction[] = [
  { status: "replied", label: "Mark replied" },
  { status: "booked", label: "Mark booked" },
  { status: "lost", label: "Mark lost" },
];

/**
 * Actions the domain transition guard would accept for this lead.
 * Booked, lost and opted out leads get none, so the UI never offers
 * a move the server would reject with 409.
 */
export function availableLeadActions(lead: Lead): readonly LeadAction[] {
  return LEAD_ACTIONS.filter((action) => canTransitionLead(lead.status, action.status));
}

/** Parses a PATCH /api/leads/:id success body. Null for any other shape. */
export function parseUpdatedLead(body: unknown): Lead | null {
  if (!isRecord(body) || body.ok !== true) {
    return null;
  }
  return parseLead(body.lead);
}

/** Replaces one lead with its server confirmed update and re-sorts. */
export function applyUpdatedLead(
  leads: readonly Lead[],
  updated: Lead,
): readonly Lead[] {
  return sortAuthenticatedLeads(
    leads.map((lead) => (lead.id === updated.id ? updated : lead)),
  );
}

/** Plain copy for a failed lead action. Never blames demo data. */
export function leadActionErrorMessage(status: number, errorCode: string | null): string {
  if (status === 401 || errorCode === "authentication_required") {
    return "Your session ended. Sign in again, then retry.";
  }
  if (status === 403 || errorCode === "permission_denied") {
    return "Your role cannot update leads. Ask an agency admin for operator access.";
  }
  if (status === 404 || errorCode === "lead_not_found") {
    return "That lead is no longer in your queue. Refresh to see the latest list.";
  }
  if (status === 409 || errorCode === "invalid_transition") {
    return "That lead already moved on. Refresh to see its current status.";
  }
  if (status === 429 || errorCode === "rate_limited") {
    return "Too many updates at once. Wait a moment, then retry.";
  }
  if (status === 503 || errorCode === "auth_not_configured") {
    return "Sign in is not configured on this deployment yet, so leads cannot be updated.";
  }
  return "That update did not save. Check your connection, then retry.";
}

/** Manual lead creation form values, as typed by a signed in operator. */
export interface ManualLeadFormValues {
  readonly clientName: string;
  readonly leadName: string;
  readonly enquiry: string;
  readonly owner: string;
  readonly escalationTarget: string;
  readonly slaMinutes: string;
}

export interface ManualLeadPayload {
  readonly clientName: string;
  readonly leadName: string;
  readonly enquiry: string;
  readonly owner: string;
  readonly escalationTarget: string;
  readonly slaMinutes: number;
}

export type ManualLeadFormResult =
  | { readonly ok: true; readonly payload: ManualLeadPayload }
  | { readonly ok: false; readonly errors: Readonly<Partial<Record<keyof ManualLeadFormValues, string>>> };

const MANUAL_FIELD_LIMITS: Readonly<Record<string, number>> = {
  clientName: 120,
  leadName: 120,
  enquiry: 500,
  owner: 120,
  escalationTarget: 120,
};

const MANUAL_FIELD_LABELS: Readonly<Record<string, string>> = {
  clientName: "Client name",
  leadName: "Lead name",
  enquiry: "Enquiry",
  owner: "Owner",
  escalationTarget: "Escalation target",
};

/**
 * Client side validation for the manual lead form. The server repeats
 * every check; this only gives fast, plain feedback before sending.
 */
export function validateManualLeadForm(values: ManualLeadFormValues): ManualLeadFormResult {
  const errors: Partial<Record<keyof ManualLeadFormValues, string>> = {};
  const trimmed = {
    clientName: values.clientName.trim(),
    leadName: values.leadName.trim(),
    enquiry: values.enquiry.trim(),
    owner: values.owner.trim(),
    escalationTarget: values.escalationTarget.trim(),
  };
  for (const [field, value] of Object.entries(trimmed)) {
    const label = MANUAL_FIELD_LABELS[field] ?? field;
    if (value.length === 0) {
      errors[field as keyof ManualLeadFormValues] = `${label} is required.`;
    } else if (value.length > (MANUAL_FIELD_LIMITS[field] ?? 120)) {
      errors[field as keyof ManualLeadFormValues] =
        `${label} must be ${MANUAL_FIELD_LIMITS[field]} characters or fewer.`;
    }
  }
  const slaText = values.slaMinutes.trim();
  const slaMinutes = slaText === "" ? 5 : Number(slaText);
  if (!Number.isInteger(slaMinutes) || slaMinutes < 1 || slaMinutes > 1440) {
    errors.slaMinutes = "Response target must be a whole number of minutes from 1 to 1440.";
  }
  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, payload: { ...trimmed, slaMinutes } };
}

/** Parses a POST /api/leads success body. Null for any other shape. */
export function parseCreatedLead(body: unknown): Lead | null {
  return parseUpdatedLead(body);
}

/** Adds a server confirmed lead, replacing any copy with the same id. */
export function applyCreatedLead(
  leads: readonly Lead[],
  created: Lead,
): readonly Lead[] {
  return sortAuthenticatedLeads([
    ...leads.filter((lead) => lead.id !== created.id),
    created,
  ]);
}

/** Plain copy for a failed manual lead creation. */
export function manualLeadErrorMessage(status: number, errorCode: string | null): string {
  if (status === 400 || errorCode === "invalid_payload") {
    return "Some details were not accepted. Check every field, then retry.";
  }
  if (status === 401 || errorCode === "authentication_required") {
    return "Your session ended. Sign in again, then retry.";
  }
  if (status === 403 || errorCode === "permission_denied") {
    return "Your role cannot add leads. Ask an agency admin for operator access.";
  }
  if (status === 429 || errorCode === "rate_limited") {
    return "Too many leads added at once. Wait a moment, then retry.";
  }
  if (status === 503 || errorCode === "auth_not_configured") {
    return "Sign in is not configured on this deployment yet, so leads cannot be added.";
  }
  return "That lead did not save. Check your connection, then retry.";
}
