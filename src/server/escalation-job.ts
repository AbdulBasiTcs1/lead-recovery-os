import type { AuditEvent } from "../domain/audit";
import {
  escalateLead,
  escalationDecision,
  shouldStopSequence,
} from "../domain/recovery";
import type { Lead } from "../domain/types";
import type { LeadRepository } from "./lead-repository";
import type { NotificationIntent, NotificationOutbox } from "./notifications";
import {
  recordAuditEvent,
  SWEEP_ACTOR,
  type AuditRepository,
} from "./audit-repository";

export interface EscalationSweepResult {
  readonly agencyId: string;
  readonly scanned: number;
  readonly alertedLeadIds: readonly string[];
  readonly escalatedLeadIds: readonly string[];
  readonly auditEvents: readonly AuditEvent[];
  readonly notifications: readonly NotificationIntent[];
}

/**
 * One pass of the background timer job for a single agency.
 *
 * A scheduler (cron, queue worker) calls this on an interval. The
 * sweep is idempotent: alertedAt and escalatedAt are stamped on the
 * lead, notification dedupe keys are stable, and terminal leads
 * (replied, booked, lost, opted out) are always skipped, so running
 * the sweep twice never double alerts or double escalates.
 */
export async function runEscalationSweep(
  repository: LeadRepository,
  outbox: NotificationOutbox,
  agencyId: string,
  now: number,
  audit?: AuditRepository,
): Promise<EscalationSweepResult> {
  const leads = await repository.list(agencyId);
  const alertedLeadIds: string[] = [];
  const escalatedLeadIds: string[] = [];
  const auditEvents: AuditEvent[] = [];
  const notifications: NotificationIntent[] = [];

  for (const lead of leads) {
    if (shouldStopSequence(lead)) {
      continue;
    }

    let current: Lead = lead;

    // The alert window is the snapshot saved on the lead at intake.
    // 0 means the agency rule asked for no early alert.
    const alertDue =
      current.alertedAt === null &&
      current.alertBeforeMinutes > 0 &&
      current.deadlineAt - now <= current.alertBeforeMinutes * 60_000;
    if (alertDue) {
      current = { ...current, alertedAt: now };
      alertedLeadIds.push(current.id);
      auditEvents.push({
        id: `${current.id}:owner-alerted:${now}`,
        leadId: current.id,
        type: "owner_alerted",
        actor: "System",
        detail: `${current.owner} alerted before the response deadline.`,
        at: now,
      });
      await recordAuditEvent(audit, {
        agencyId,
        action: "sweep_alert_queued",
        ...SWEEP_ACTOR,
        subjectType: "lead",
        subjectId: current.id,
        subjectLabel: `${current.leadName} at ${current.clientName}`,
        detail: `Owner alert queued for ${current.owner} before the response deadline. Queued is not sent.`,
        createdAt: now,
      });
      notifications.push(
        await outbox.enqueue({
          id: `ntf-owner-alert-${current.id}`,
          agencyId,
          leadId: current.id,
          kind: "owner_alert",
          recipient: current.owner,
          subject: `Lead waiting: ${current.clientName}`,
          body: `${current.leadName} asked about ${current.enquiry}. Please reply before the deadline.`,
          status: "queued",
          createdAt: now,
          dedupeKey: `owner-alert:${current.id}`,
        }),
      );
    }

    const decision = escalationDecision(current, now);
    if (decision.escalate && decision.target !== null) {
      current = escalateLead(current, now);
      escalatedLeadIds.push(current.id);
      auditEvents.push({
        id: `${current.id}:escalated:${now}`,
        leadId: current.id,
        type: "escalated",
        actor: "System",
        detail: `Escalated to ${decision.target}. ${decision.reason}`,
        at: now,
      });
      await recordAuditEvent(audit, {
        agencyId,
        action: "lead_escalated",
        ...SWEEP_ACTOR,
        subjectType: "lead",
        subjectId: current.id,
        subjectLabel: `${current.leadName} at ${current.clientName}`,
        detail: `Escalated to ${decision.target} after the response deadline. Escalation alert queued, not sent.`,
        createdAt: now,
      });
      notifications.push(
        await outbox.enqueue({
          id: `ntf-escalation-${current.id}`,
          agencyId,
          leadId: current.id,
          kind: "escalation_alert",
          recipient: decision.target,
          subject: `Response deadline breached: ${current.clientName}`,
          body: `${current.leadName} has waited past the response deadline for ${current.clientName}. Owner: ${current.owner}.`,
          status: "queued",
          createdAt: now,
          dedupeKey: `escalation:${current.id}`,
        }),
      );
    }

    if (current !== lead) {
      await repository.update(agencyId, current);
    }
  }

  return {
    agencyId,
    scanned: leads.length,
    alertedLeadIds,
    escalatedLeadIds,
    auditEvents,
    notifications,
  };
}
