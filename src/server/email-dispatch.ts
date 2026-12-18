import { markDraftSent, DraftError, type MessageDraft } from "../domain/drafting";
import type { Lead } from "../domain/types";

/**
 * Email provider boundary. No provider is connected yet, so dispatch
 * only queues an intent after human approval. A provider adapter
 * (Resend, Postmark, SES) implements EmailProvider and is the only
 * place allowed to report "sent", after provider confirmation.
 */
export interface EmailMessage {
  readonly to: string;
  readonly subject: string;
  readonly body: string;
  readonly dedupeKey: string;
}

export interface EmailProvider {
  readonly name: string;
  send(message: EmailMessage): Promise<{ providerMessageId: string }>;
}

export interface QueuedEmail extends EmailMessage {
  readonly agencyId: string;
  readonly leadId: string;
  readonly draftId: string;
  readonly status: "queued";
  readonly queuedAt: number;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function queueApprovedEmail(args: {
  draft: MessageDraft; lead: Lead; to: string; subject: string; now: number;
}): { queued: QueuedEmail; sentDraft: MessageDraft } {
  const to = args.to.trim().toLowerCase();
  if (!EMAIL.test(to) || to.length > 254) throw new DraftError("A valid recipient email is required");
  const subject = args.subject.replace(/[\r\n]/g, " ").trim();
  if (subject === "" || subject.length > 200) throw new DraftError("Subject is empty or too long");
  // Enforces approval, tenant match and opt out / terminal guards.
  const sentDraft = markDraftSent(args.draft, args.lead);
  return {
    sentDraft,
    queued: {
      agencyId: args.lead.agencyId, leadId: args.lead.id, draftId: args.draft.id,
      to, subject, body: args.draft.body,
      dedupeKey: `email:${args.draft.id}`,
      status: "queued", queuedAt: args.now,
    },
  };
}
