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
