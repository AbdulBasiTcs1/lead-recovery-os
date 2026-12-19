import { getSlaStatus } from "./recovery";
import type { Lead } from "./types";

export type TeamRole = "agency_admin" | "operator" | "client_viewer";

export interface TeamMember {
  readonly name: string;
  readonly role: TeamRole;
  readonly scope: string;
}

export interface RecoveryRule {
  readonly id: string;
  readonly name: string;
  readonly slaMinutes: number;
  readonly alertBeforeMinutes: number;
  readonly escalationTarget: string;
  readonly stopConditions: readonly string[];
}

export interface MessageTemplate {
  readonly id: string;
  readonly name: string;
  readonly channel: string;
  readonly body: string;
  readonly requiresApproval: boolean;
}

export interface ClientSummary {
  readonly clientName: string;
  readonly total: number;
  readonly waiting: number;
  readonly atRisk: number;
  readonly breached: number;
  readonly recovered: number;
  readonly booked: number;
  readonly medianResponseSeconds: number | null;
  readonly owners: readonly string[];
}

export const DEMO_TEAM: readonly TeamMember[] = [
  { name: "Sara Khan", role: "agency_admin", scope: "All demo clients" },
  { name: "James Miller", role: "operator", scope: "North Roofing" },
  { name: "Aisha Khan", role: "operator", scope: "Harbor Legal" },
  { name: "Practice Manager", role: "client_viewer", scope: "Bright Dental, read only proof" },
];

export const DEMO_RULES: readonly RecoveryRule[] = [
  {
    id: "rule-standard",
    name: "Standard 5 minute response",
    slaMinutes: 5,
    alertBeforeMinutes: 3,
    escalationTarget: "Client manager on duty",
    stopConditions: ["Lead replies", "Lead books", "Lead opts out", "Marked lost"],
  },
  {
    id: "rule-after-hours",
    name: "After hours acknowledgement",
    slaMinutes: 10,
    alertBeforeMinutes: 5,
    escalationTarget: "Intake Lead",
    stopConditions: ["Lead replies", "Lead books", "Lead opts out"],
  },
  {
    id: "rule-missed-call",
    name: "Missed call rescue",
    slaMinutes: 5,
    alertBeforeMinutes: 2,
    escalationTarget: "Operations Manager",
    stopConditions: ["Callback completed", "Lead books", "Lead opts out", "Marked lost"],
  },
];

export const DEMO_TEMPLATES: readonly MessageTemplate[] = [
  {
    id: "template-acknowledge",
    name: "Fast acknowledgement",
    channel: "SMS + Email",
    body: "Hi {{lead_name}}, thanks for contacting {{client_name}}. We are on it and will confirm the next step shortly.",
    requiresApproval: true,
  },
  {
    id: "template-two-options",
    name: "Two time options",
    channel: "SMS + Email",
    body: "Hi {{lead_name}}, thanks for reaching out to {{client_name}}. Would {{option_one}} or {{option_two}} work better?",
    requiresApproval: true,
  },
  {
    id: "template-missed-call",
    name: "Missed call apology",
    channel: "SMS",
    body: "Hi {{lead_name}}, sorry we missed your call to {{client_name}}. Would a callback now or later today suit you?",
    requiresApproval: true,
  },
];

const ROLE_PERMISSIONS: Readonly<Record<TeamRole, ReadonlySet<string>>> = {
  agency_admin: new Set([
    "leads:read",
    "leads:write",
    "clients:read",
    "clients:write",
    "jobs:run",
    "rules:read",
    "rules:write",
    "templates:read",
    "templates:write",
    "team:read",
    "team:write",
    "proof:read",
    "integrations:read",
    "integrations:write",
    "audit:read",
  ]),
  operator: new Set([
    "leads:read",
    "leads:write",
    "clients:read",
    "clients:write",
    "jobs:run",
    "rules:read",
    "templates:read",
    "team:read",
    "proof:read",
    "integrations:read",
    "audit:read",
  ]),
  client_viewer: new Set(["proof:read"]),
};

export function roleCan(role: TeamRole, permission: string): boolean {
  return ROLE_PERMISSIONS[role].has(permission);
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? null;
  const lower = sorted[middle - 1];
  const upper = sorted[middle];
  if (lower === undefined || upper === undefined) return null;
  return Math.round((lower + upper) / 2);
}

/** Per client proof summary. Demo leads stay labelled by the caller. */
export function summarizeClients(leads: readonly Lead[], now: number): ClientSummary[] {
  const byClient = new Map<string, Lead[]>();
  for (const lead of leads) {
    const list = byClient.get(lead.clientName) ?? [];
    list.push(lead);
    byClient.set(lead.clientName, list);
  }

  return [...byClient.entries()]
    .map(([clientName, clientLeads]) => ({
      clientName,
      total: clientLeads.length,
      waiting: clientLeads.filter((lead) => lead.status === "awaiting_response").length,
      atRisk: clientLeads.filter((lead) => getSlaStatus(lead, now) === "at_risk").length,
      breached: clientLeads.filter((lead) => getSlaStatus(lead, now) === "breached").length,
      recovered: clientLeads.filter((lead) => lead.recoverySentAt !== null).length,
      booked: clientLeads.filter((lead) => lead.bookedAt !== null || lead.status === "booked").length,
      medianResponseSeconds: median(
        clientLeads
          .filter((lead) => lead.respondedAt !== null)
          .map((lead) => Math.max(0, Math.round(((lead.respondedAt ?? lead.receivedAt) - lead.receivedAt) / 1000))),
      ),
      owners: [...new Set(clientLeads.map((lead) => lead.owner))].sort(),
    }))
    .sort((a, b) => b.breached - a.breached || b.waiting - a.waiting || a.clientName.localeCompare(b.clientName));
}
