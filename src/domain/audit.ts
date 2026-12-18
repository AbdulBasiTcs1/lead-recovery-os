import type { Lead } from "./types";

export type AuditEventType =
  | "lead_captured"
  | "owner_alerted"
  | "deadline_breached"
  | "escalated"
  | "recovery_sent"
  | "lead_replied"
  | "lead_booked"
  | "lead_lost"
  | "lead_opted_out";

export interface AuditEvent {
  readonly id: string;
  readonly leadId: string;
  readonly type: AuditEventType;
  readonly actor: string;
  readonly detail: string;
  readonly at: number;
}

/**
 * Derives the append only audit timeline for a lead from its recorded
 * timestamps. When persistence lands, stored audit rows replace this
 * derivation behind the same shape, so the UI does not change.
 */
export function auditTimelineForLead(lead: Lead, now: number): AuditEvent[] {
  const events: AuditEvent[] = [
    {
      id: `${lead.id}:captured`,
      leadId: lead.id,
      type: "lead_captured",
      actor: "System",
      detail: `${lead.sourceLabel} lead captured for ${lead.clientName}.`,
      at: lead.receivedAt,
    },
  ];

  if (lead.alertedAt !== null) {
    events.push({
      id: `${lead.id}:alerted`,
      leadId: lead.id,
      type: "owner_alerted",
      actor: "System",
      detail: `${lead.owner} alerted with a response deadline.`,
      at: lead.alertedAt,
    });
  }

  if (lead.status === "awaiting_response" && now >= lead.deadlineAt) {
    events.push({
      id: `${lead.id}:breached`,
      leadId: lead.id,
      type: "deadline_breached",
      actor: "System",
      detail: "Response deadline passed without a reply.",
      at: lead.deadlineAt,
    });
  }

  if (lead.escalatedAt !== null) {
    events.push({
      id: `${lead.id}:escalated`,
      leadId: lead.id,
      type: "escalated",
      actor: "System",
      detail: `Escalated to ${lead.escalationTarget}.`,
      at: lead.escalatedAt,
    });
  }

  if (lead.recoverySentAt !== null) {
    events.push({
      id: `${lead.id}:recovery`,
      leadId: lead.id,
      type: "recovery_sent",
      actor: lead.owner,
      detail: `Human approved recovery message sent. Sequence step ${lead.sequenceStep}.`,
      at: lead.recoverySentAt,
    });
  }

  if (lead.respondedAt !== null && lead.status !== "booked") {
    events.push({
      id: `${lead.id}:replied`,
      leadId: lead.id,
      type: "lead_replied",
      actor: lead.leadName,
      detail: "Lead replied. Recovery sequence stopped.",
      at: lead.respondedAt,
    });
  }

  if (lead.bookedAt !== null) {
    events.push({
      id: `${lead.id}:booked`,
      leadId: lead.id,
      type: "lead_booked",
      actor: lead.owner,
      detail: "Booking confirmed. Recovery sequence stopped.",
      at: lead.bookedAt,
    });
  }

  if (lead.status === "lost") {
    events.push({
      id: `${lead.id}:lost`,
      leadId: lead.id,
      type: "lead_lost",
      actor: lead.owner,
      detail: "Marked lost. Recovery sequence stopped.",
      at: lead.respondedAt ?? lead.receivedAt,
    });
  }

  if (lead.status === "opted_out") {
    events.push({
      id: `${lead.id}:opted-out`,
      leadId: lead.id,
      type: "lead_opted_out",
      actor: lead.leadName,
      detail: "Lead opted out. All sequences stopped.",
      at: lead.respondedAt ?? lead.receivedAt,
    });
  }

  return events.sort((a, b) => a.at - b.at);
}
