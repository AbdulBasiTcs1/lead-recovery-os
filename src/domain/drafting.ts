import type { Lead } from "./types";
import type { MessageTemplate } from "./workspace";

/**
 * Draft boundary. A draft (template rendered or AI proposed) is never
 * sendable until a human approves the exact text. Drafts may only use
 * approved client facts supplied by the agency; unknown placeholders
 * fail closed instead of inventing details such as prices or times.
 */
export interface ApprovedFacts {
  readonly lead_name: string;
  readonly client_name: string;
  readonly option_one?: string;
  readonly option_two?: string;
  readonly callback_window?: string;
}

export type DraftOrigin = "template" | "ai_provider";
export type DraftStatus = "pending_approval" | "approved" | "rejected" | "sent";

export interface MessageDraft {
  readonly id: string;
  readonly agencyId: string;
  readonly leadId: string;
  readonly templateId: string | null;
  readonly origin: DraftOrigin;
  readonly body: string;
  readonly status: DraftStatus;
  readonly createdAt: number;
  readonly decidedBy: string | null;
  readonly decidedAt: number | null;
}

export class DraftError extends Error {}

const PLACEHOLDER = /\{\{\s*([a-z_]+)\s*\}\}/g;
const MAX_BODY = 1000;

function clean(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
}

export function renderTemplate(template: MessageTemplate, facts: ApprovedFacts): string {
  const values: Record<string, string | undefined> = { ...facts };
  const rendered = template.body.replace(PLACEHOLDER, (_match, key: string) => {
    const value = values[key];
    if (value === undefined || clean(value) === "") {
      throw new DraftError(`Missing approved fact: ${key}`);
    }
    return clean(value);
  });
  if (rendered.includes("{{") || rendered.includes("}}")) {
    throw new DraftError("Template contains an unresolved placeholder");
  }
  const body = clean(rendered);
  if (body === "" || body.length > MAX_BODY) throw new DraftError("Draft body is empty or too long");
  return body;
}

export function factsForLead(lead: Lead, extra: Partial<ApprovedFacts> = {}): ApprovedFacts {
  return { lead_name: lead.leadName, client_name: lead.clientName, ...extra };
}

function assertDraftable(lead: Lead): void {
  if (lead.status === "opted_out") throw new DraftError("Lead has opted out; drafting is blocked");
  if (lead.status === "booked" || lead.status === "lost") {
    throw new DraftError(`Lead is ${lead.status}; recovery drafting is closed`);
  }
}

export function createTemplateDraft(args: {
  id: string; lead: Lead; template: MessageTemplate; facts: ApprovedFacts; now: number;
}): MessageDraft {
  assertDraftable(args.lead);
  return {
    id: args.id, agencyId: args.lead.agencyId, leadId: args.lead.id,
    templateId: args.template.id, origin: "template",
    body: renderTemplate(args.template, args.facts),
    status: "pending_approval", createdAt: args.now, decidedBy: null, decidedAt: null,
  };
}

/** AI providers implement this. Input is approved facts only, never raw CRM dumps. */
export interface AiDraftProvider {
  readonly name: string;
  propose(input: { lead: Lead; facts: ApprovedFacts; instruction: string }): Promise<string>;
}

export async function createAiDraft(args: {
  id: string; lead: Lead; provider: AiDraftProvider; facts: ApprovedFacts;
  instruction: string; now: number;
}): Promise<MessageDraft> {
  assertDraftable(args.lead);
  const body = clean(await args.provider.propose({
    lead: args.lead, facts: args.facts, instruction: clean(args.instruction).slice(0, 500),
  }));
  if (body === "" || body.length > MAX_BODY) throw new DraftError("AI draft is empty or too long");
  if (body.includes("{{")) throw new DraftError("AI draft contains an unresolved placeholder");
  return {
    id: args.id, agencyId: args.lead.agencyId, leadId: args.lead.id,
    templateId: null, origin: "ai_provider", body,
    status: "pending_approval", createdAt: args.now, decidedBy: null, decidedAt: null,
  };
}

export function decideDraft(draft: MessageDraft, decision: "approved" | "rejected", by: string, now: number): MessageDraft {
  if (draft.status !== "pending_approval") throw new DraftError(`Draft is already ${draft.status}`);
  if (clean(by) === "") throw new DraftError("Approver identity is required");
  return { ...draft, status: decision, decidedBy: clean(by), decidedAt: now };
}

/** Editing approved text returns it to pending approval. Exact text is what gets approved. */
export function editDraft(draft: MessageDraft, body: string): MessageDraft {
  if (draft.status === "sent" || draft.status === "rejected") throw new DraftError(`Draft is ${draft.status}`);
  const cleaned = clean(body);
  if (cleaned === "" || cleaned.length > MAX_BODY) throw new DraftError("Draft body is empty or too long");
  return { ...draft, body: cleaned, status: "pending_approval", decidedBy: null, decidedAt: null };
}

export function markDraftSent(draft: MessageDraft, lead: Lead): MessageDraft {
  assertDraftable(lead);
  if (draft.agencyId !== lead.agencyId || draft.leadId !== lead.id) {
    throw new DraftError("Draft does not belong to this lead");
  }
  if (draft.status !== "approved") throw new DraftError("Human approval is required before sending");
  return { ...draft, status: "sent" };
}
