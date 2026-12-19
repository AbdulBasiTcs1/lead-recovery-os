export type LeadStatus =
  | "awaiting_response"
  | "replied"
  | "booked"
  | "lost"
  | "opted_out";

export type SlaStatus = "on_track" | "at_risk" | "breached" | "stopped";

export type LeadSource =
  | "website_form"
  | "missed_call"
  | "instagram_dm"
  | "google_ads"
  | "crm_webhook"
  | "manual_demo"
  | "manual_entry";

export interface Lead {
  readonly id: string;
  /** Tenant scope. Every lead belongs to exactly one agency. */
  readonly agencyId: string;
  /** Client location inside the agency. Scoped by agencyId, never global. */
  readonly clientId: string;
  readonly clientName: string;
  readonly leadName: string;
  readonly enquiry: string;
  readonly source: LeadSource;
  readonly sourceLabel: string;
  readonly channelLabel: string;
  readonly owner: string;
  readonly escalationTarget: string;
  readonly status: LeadStatus;
  readonly receivedAt: number;
  readonly deadlineAt: number;
  readonly alertedAt: number | null;
  readonly escalatedAt: number | null;
  readonly recoverySentAt: number | null;
  readonly respondedAt: number | null;
  readonly bookedAt: number | null;
  readonly sequenceStep: number;
  /**
   * Snapshot of the agency default recovery rule applied at intake, or
   * null when no default rule existed. Snapshotted so editing or
   * deleting the rule later never rewrites an existing lead standard.
   */
  readonly recoveryRuleName: string | null;
  /** Minutes before the deadline to alert the owner. 0 means no early alert. */
  readonly alertBeforeMinutes: number;
  /** Snapshot of the rule recovery attempt cap, or null without a rule. */
  readonly maxRecoveryAttempts: number | null;
  readonly messageDraft: string;
  readonly demo: boolean;
}

export interface RecoveryMetrics {
  readonly atRisk: number;
  readonly breached: number;
  readonly recovered: number;
  readonly booked: number;
  readonly medianResponseSeconds: number | null;
}
