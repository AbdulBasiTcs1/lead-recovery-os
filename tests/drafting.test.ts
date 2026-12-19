import { describe, expect, it } from "vitest";
import { createAiDraft, createTemplateDraft, decideDraft, editDraft, factsForLead, markDraftSent, renderTemplate, DraftError } from "../src/domain/drafting";
import { DEMO_TEMPLATES } from "../src/domain/workspace";
import type { Lead } from "../src/domain/types";

const lead: Lead = {
  id: "lead-1", agencyId: "agency-1", clientId: "client-1", clientName: "Bright Dental",
  leadName: "Maya", enquiry: "Cleaning", source: "website_form", sourceLabel: "Website",
  channelLabel: "Email", owner: "Sara", escalationTarget: "Manager",
  status: "awaiting_response", receivedAt: 0, deadlineAt: 300000, alertedAt: null,
  escalatedAt: null, recoverySentAt: null, respondedAt: null, bookedAt: null,
  sequenceStep: 0, recoveryRuleName: null, alertBeforeMinutes: 3, maxRecoveryAttempts: null, messageDraft: "", demo: true,
};
const template = DEMO_TEMPLATES[0]!;

describe("draft boundary", () => {
  it("renders only approved facts", () => {
    expect(renderTemplate(template, factsForLead(lead))).toContain("Hi Maya");
    expect(() => renderTemplate(DEMO_TEMPLATES[1]!, factsForLead(lead))).toThrow(DraftError);
  });
  it("requires human approval of exact text before sending", () => {
    const draft = createTemplateDraft({ id: "d1", lead, template, facts: factsForLead(lead), now: 1 });
    expect(() => markDraftSent(draft, lead)).toThrow(/approval/);
    const approved = decideDraft(draft, "approved", "Sara Khan", 2);
    expect(markDraftSent(approved, lead).status).toBe("sent");
    const edited = editDraft(approved, "Changed text");
    expect(edited.status).toBe("pending_approval");
    expect(() => markDraftSent(edited, lead)).toThrow(/approval/);
  });
  it("blocks opted out and cross tenant sends", () => {
    expect(() => createTemplateDraft({ id: "d2", lead: { ...lead, status: "opted_out" }, template, facts: factsForLead(lead), now: 1 })).toThrow(/opted out/);
    const approved = decideDraft(createTemplateDraft({ id: "d3", lead, template, facts: factsForLead(lead), now: 1 }), "approved", "Sara", 2);
    expect(() => markDraftSent(approved, { ...lead, agencyId: "other" })).toThrow(/does not belong/);
  });
  it("AI drafts enter pending approval, never sendable directly", async () => {
    const draft = await createAiDraft({
      id: "d4", lead, facts: factsForLead(lead), instruction: "Be brief", now: 1,
      provider: { name: "test", propose: async () => "Hi Maya, we can help." },
    });
    expect(draft.status).toBe("pending_approval");
    expect(draft.origin).toBe("ai_provider");
  });
});

import { queueApprovedEmail } from "../src/server/email-dispatch";
describe("email dispatch boundary", () => {
  it("queues only approved drafts and never claims sent", () => {
    const draft = createTemplateDraft({ id: "d5", lead, template, facts: factsForLead(lead), now: 1 });
    expect(() => queueApprovedEmail({ draft, lead, to: "maya@example.com", subject: "Next step", now: 2 })).toThrow(/approval/);
    const approved = decideDraft(draft, "approved", "Sara", 2);
    const { queued } = queueApprovedEmail({ draft: approved, lead, to: " Maya@Example.com ", subject: "Next step", now: 3 });
    expect(queued.status).toBe("queued");
    expect(queued.to).toBe("maya@example.com");
    expect(() => queueApprovedEmail({ draft: approved, lead, to: "not-an-email", subject: "x", now: 3 })).toThrow(/valid recipient/);
  });
});
