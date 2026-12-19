import {
  createTemplateDraft,
  decideDraft,
  DraftError,
  editDraft,
  factsForLead,
  markDraftSent,
  type MessageDraft,
} from "./drafting";
import type { Lead } from "./types";
import { DEMO_TEMPLATES } from "./workspace";

/**
 * Inspector draft panel state. Drafts live per lead and every transition
 * goes through the drafting boundary, so the UI can never send text that
 * a human has not approved exactly as written.
 */
export type DraftPanelState = Readonly<Record<string, MessageDraft>>;

export const DEMO_APPROVER = "Demo operator";

const ACK_TEMPLATE = DEMO_TEMPLATES.find((template) => template.id === "template-acknowledge");

export function draftStatusLabel(draft: MessageDraft): string {
  switch (draft.status) {
    case "pending_approval":
      return "Pending approval";
    case "approved":
      return "Approved exact text";
    case "rejected":
      return "Rejected";
    case "sent":
      return "Sent in demo";
  }
}

export function draftOriginLabel(draft: MessageDraft): string {
  if (draft.origin === "ai_provider") return "AI provider draft, approved facts only";
  const template = DEMO_TEMPLATES.find((item) => item.id === draft.templateId);
  return template ? `Template: ${template.name}` : "Template draft";
}

/** Existing panel draft for the lead, or a fresh template draft from approved facts. */
export function draftForLead(state: DraftPanelState, lead: Lead, now: number): MessageDraft {
  const existing = state[lead.id];
  if (existing) return existing;
  if (!ACK_TEMPLATE) throw new DraftError("Acknowledgement template is missing");
  return createTemplateDraft({
    id: `draft-${lead.id}`,
    lead,
    template: ACK_TEMPLATE,
    facts: factsForLead(lead),
    now,
  });
}

export function canSendDraft(draft: MessageDraft, lead: Lead): boolean {
  return (
    draft.status === "approved" &&
    draft.agencyId === lead.agencyId &&
    draft.leadId === lead.id &&
    lead.status === "awaiting_response"
  );
}

function withDraft(state: DraftPanelState, draft: MessageDraft): DraftPanelState {
  return { ...state, [draft.leadId]: draft };
}

export function approvePanelDraft(
  state: DraftPanelState,
  lead: Lead,
  now: number,
): DraftPanelState {
  return withDraft(state, decideDraft(draftForLead(state, lead, now), "approved", DEMO_APPROVER, now));
}

export function rejectPanelDraft(
  state: DraftPanelState,
  lead: Lead,
  now: number,
): DraftPanelState {
  return withDraft(state, decideDraft(draftForLead(state, lead, now), "rejected", DEMO_APPROVER, now));
}

/** Saving an edit always returns the draft to pending approval. */
export function editPanelDraft(
  state: DraftPanelState,
  lead: Lead,
  body: string,
  now: number,
): DraftPanelState {
  return withDraft(state, editDraft(draftForLead(state, lead, now), body));
}

/** Throws DraftError unless the exact approved text is being sent for this lead. */
export function sendPanelDraft(
  state: DraftPanelState,
  lead: Lead,
  now: number,
): DraftPanelState {
  return withDraft(state, markDraftSent(draftForLead(state, lead, now), lead));
}

/** Start over from the template after a rejection. */
export function regeneratePanelDraft(
  state: DraftPanelState,
  lead: Lead,
  now: number,
): DraftPanelState {
  if (!ACK_TEMPLATE) throw new DraftError("Acknowledgement template is missing");
  return withDraft(
    state,
    createTemplateDraft({
      id: `draft-${lead.id}-${now}`,
      lead,
      template: ACK_TEMPLATE,
      facts: factsForLead(lead),
      now,
    }),
  );
}
