import type { Lead, LeadStatus, RecoveryMetrics, SlaStatus } from "./types";

export const AT_RISK_WINDOW_MS = 3 * 60 * 1000;
export const DEFAULT_SLA_MINUTES = 5;

const TERMINAL_STATUSES: ReadonlySet<LeadStatus> = new Set([
  "replied",
  "booked",
  "lost",
  "opted_out",
]);

export function isTerminalStatus(status: LeadStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}

export function getSlaStatus(lead: Lead, now: number): SlaStatus {
  if (isTerminalStatus(lead.status)) {
    return "stopped";
  }
  if (now >= lead.deadlineAt) {
    return "breached";
  }
  if (lead.deadlineAt - now <= AT_RISK_WINDOW_MS) {
    return "at_risk";
  }
  return "on_track";
}

export function secondsRemaining(lead: Lead, now: number): number {
  return Math.ceil((lead.deadlineAt - now) / 1000);
}

export function formatCountdown(totalSeconds: number): string {
  const absolute = Math.abs(totalSeconds);
  const minutes = Math.floor(absolute / 60);
  const seconds = absolute % 60;
  const label = `${minutes}m ${seconds.toString().padStart(2, "0")}s`;
  return totalSeconds < 0 ? `${label} over` : label;
}

export function formatDuration(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${seconds.toString().padStart(2, "0")}s`;
}

export function shouldStopSequence(lead: Lead): boolean {
  return isTerminalStatus(lead.status);
}

export function shouldEscalate(lead: Lead, now: number): boolean {
  return (
    !shouldStopSequence(lead) &&
    lead.escalatedAt === null &&
    now >= lead.deadlineAt
  );
}

export function escalationDecision(
  lead: Lead,
  now: number,
): { readonly escalate: boolean; readonly target: string | null; readonly reason: string } {
  if (shouldStopSequence(lead)) {
    return { escalate: false, target: null, reason: "Sequence stopped by lead outcome." };
  }
  if (lead.escalatedAt !== null) {
    return { escalate: false, target: null, reason: "Already escalated." };
  }
  if (now < lead.deadlineAt) {
    return { escalate: false, target: null, reason: "Deadline has not passed." };
  }
  return {
    escalate: true,
    target: lead.escalationTarget,
    reason: "Response deadline breached without a reply.",
  };
}

export function approveRecoveryMessage(lead: Lead, now: number): Lead {
  if (shouldStopSequence(lead) || lead.messageDraft.trim().length === 0) {
    return lead;
  }
  return {
    ...lead,
    recoverySentAt: now,
    sequenceStep: lead.sequenceStep + 1,
  };
}

export function escalateLead(lead: Lead, now: number): Lead {
  if (shouldStopSequence(lead) || lead.escalatedAt !== null) {
    return lead;
  }
  return { ...lead, escalatedAt: now };
}

const ALLOWED_TRANSITIONS: Readonly<Record<LeadStatus, ReadonlySet<LeadStatus>>> = {
  awaiting_response: new Set(["replied", "booked", "lost", "opted_out"]),
  replied: new Set(["booked", "lost", "opted_out"]),
  booked: new Set(),
  lost: new Set(),
  opted_out: new Set(),
};

export function canTransitionLead(from: LeadStatus, to: LeadStatus): boolean {
  return ALLOWED_TRANSITIONS[from].has(to);
}

export function transitionLead(lead: Lead, status: LeadStatus, now: number): Lead {
  if (!canTransitionLead(lead.status, status)) {
    return lead;
  }
  return {
    ...lead,
    status,
    respondedAt: status === "replied" || status === "booked" ? lead.respondedAt ?? now : lead.respondedAt,
    bookedAt: status === "booked" ? lead.bookedAt ?? now : lead.bookedAt,
  };
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[middle] ?? null;
  }
  const lower = sorted[middle - 1];
  const upper = sorted[middle];
  if (lower === undefined || upper === undefined) {
    return null;
  }
  return Math.round((lower + upper) / 2);
}

export function computeRecoveryMetrics(leads: readonly Lead[], now: number): RecoveryMetrics {
  const responseSeconds = leads
    .filter((lead) => lead.respondedAt !== null)
    .map((lead) => Math.max(0, Math.round(((lead.respondedAt ?? lead.receivedAt) - lead.receivedAt) / 1000)));

  return {
    atRisk: leads.filter((lead) => getSlaStatus(lead, now) === "at_risk").length,
    breached: leads.filter((lead) => getSlaStatus(lead, now) === "breached").length,
    recovered: leads.filter((lead) => lead.recoverySentAt !== null).length,
    booked: leads.filter((lead) => lead.bookedAt !== null || lead.status === "booked").length,
    medianResponseSeconds: median(responseSeconds),
  };
}
