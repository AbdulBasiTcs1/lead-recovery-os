import { formatDuration, getSlaStatus } from "./recovery";
import type { Lead } from "./types";

/**
 * Live proof report computed only from the signed in agency leads the
 * server returned. Nothing here invents a result: every count is a
 * direct tally of those leads, percentages are null when their
 * denominator is empty, and the scope is the leads currently in the
 * queue because no date range filter exists yet.
 */

export interface ProofClientRow {
  readonly clientName: string;
  readonly total: number;
  readonly waiting: number;
  readonly breachedNow: number;
  readonly replied: number;
  readonly booked: number;
  readonly lost: number;
  readonly escalated: number;
  readonly medianResponseSeconds: number | null;
}

export interface ProofReport {
  readonly total: number;
  readonly waiting: number;
  readonly atRisk: number;
  readonly breachedNow: number;
  /** Responded after the deadline, escalated, or still waiting past it. */
  readonly missedDeadline: number;
  readonly replied: number;
  readonly booked: number;
  readonly lost: number;
  readonly optedOut: number;
  readonly escalated: number;
  readonly recoverySent: number;
  readonly responded: number;
  readonly respondedWithinTarget: number;
  /** Share of responded leads answered by their deadline. Null if none responded. */
  readonly withinTargetPercent: number | null;
  /** Share of all leads that booked. Null when there are no leads. */
  readonly bookedPercent: number | null;
  readonly medianResponseSeconds: number | null;
  readonly clients: readonly ProofClientRow[];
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

function responseSeconds(lead: Lead): number | null {
  if (lead.respondedAt === null) return null;
  return Math.max(0, Math.round((lead.respondedAt - lead.receivedAt) / 1000));
}

function missedDeadline(lead: Lead, now: number): boolean {
  if (lead.escalatedAt !== null) return true;
  if (lead.respondedAt !== null) return lead.respondedAt > lead.deadlineAt;
  return lead.status === "awaiting_response" && now >= lead.deadlineAt;
}

function percent(part: number, whole: number): number | null {
  if (whole <= 0) return null;
  return Math.round((part / whole) * 1000) / 10;
}

export function buildProofReport(leads: readonly Lead[], now: number): ProofReport {
  const respondedLeads = leads.filter((lead) => lead.respondedAt !== null);
  const withinTarget = respondedLeads.filter(
    (lead) => (lead.respondedAt ?? Number.POSITIVE_INFINITY) <= lead.deadlineAt,
  ).length;
  const booked = leads.filter(
    (lead) => lead.status === "booked" || lead.bookedAt !== null,
  ).length;

  const byClient = new Map<string, Lead[]>();
  for (const lead of leads) {
    const list = byClient.get(lead.clientName) ?? [];
    list.push(lead);
    byClient.set(lead.clientName, list);
  }
  const clients = [...byClient.entries()]
    .map(([clientName, clientLeads]) => ({
      clientName,
      total: clientLeads.length,
      waiting: clientLeads.filter((lead) => lead.status === "awaiting_response").length,
      breachedNow: clientLeads.filter((lead) => getSlaStatus(lead, now) === "breached").length,
      replied: clientLeads.filter((lead) => lead.status === "replied").length,
      booked: clientLeads.filter(
        (lead) => lead.status === "booked" || lead.bookedAt !== null,
      ).length,
      lost: clientLeads.filter((lead) => lead.status === "lost").length,
      escalated: clientLeads.filter((lead) => lead.escalatedAt !== null).length,
      medianResponseSeconds: median(
        clientLeads
          .map(responseSeconds)
          .filter((value): value is number => value !== null),
      ),
    }))
    .sort(
      (a, b) =>
        b.breachedNow - a.breachedNow ||
        b.waiting - a.waiting ||
        a.clientName.localeCompare(b.clientName),
    );

  return {
    total: leads.length,
    waiting: leads.filter((lead) => lead.status === "awaiting_response").length,
    atRisk: leads.filter((lead) => getSlaStatus(lead, now) === "at_risk").length,
    breachedNow: leads.filter((lead) => getSlaStatus(lead, now) === "breached").length,
    missedDeadline: leads.filter((lead) => missedDeadline(lead, now)).length,
    replied: leads.filter((lead) => lead.status === "replied").length,
    booked,
    lost: leads.filter((lead) => lead.status === "lost").length,
    optedOut: leads.filter((lead) => lead.status === "opted_out").length,
    escalated: leads.filter((lead) => lead.escalatedAt !== null).length,
    recoverySent: leads.filter((lead) => lead.recoverySentAt !== null).length,
    responded: respondedLeads.length,
    respondedWithinTarget: withinTarget,
    withinTargetPercent: percent(withinTarget, respondedLeads.length),
    bookedPercent: percent(booked, leads.length),
    medianResponseSeconds: median(
      leads.map(responseSeconds).filter((value): value is number => value !== null),
    ),
    clients,
  };
}

/** Plain label for a percent that may not exist yet. Never shows 0% for no data. */
export function proofPercentLabel(value: number | null): string {
  return value === null ? "No data yet" : `${value.toFixed(1)}%`;
}

export function proofMedianLabel(seconds: number | null): string {
  return seconds === null ? "No responses yet" : formatDuration(seconds);
}
