import { describe, expect, it } from "vitest";

import {
  approvePanelDraft,
  canSendDraft,
  draftForLead,
  draftOriginLabel,
  draftStatusLabel,
  editPanelDraft,
  regeneratePanelDraft,
  rejectPanelDraft,
  sendPanelDraft,
} from "../src/domain/draft-panel";
import { DraftError } from "../src/domain/drafting";
import { createDemoLeads, DEMO_NOW } from "../src/domain/seed";

const lead = createDemoLeads().find((item) => item.id === "demo-bright-dental");
if (!lead) throw new Error("seed lead missing");

describe("draft panel", () => {
  it("creates a pending template draft from approved facts only", () => {
    const draft = draftForLead({}, lead, DEMO_NOW);
    expect(draft.status).toBe("pending_approval");
    expect(draft.body).toContain("Bright Dental");
    expect(draft.body).not.toContain("{{");
    expect(draftStatusLabel(draft)).toBe("Pending approval");
    expect(draftOriginLabel(draft)).toContain("Fast acknowledgement");
    expect(canSendDraft(draft, lead)).toBe(false);
  });

  it("blocks sending before approval and after rejection", () => {
    expect(() => sendPanelDraft({}, lead, DEMO_NOW)).toThrow(DraftError);
    const rejected = rejectPanelDraft({}, lead, DEMO_NOW);
    expect(() => sendPanelDraft(rejected, lead, DEMO_NOW)).toThrow(DraftError);
  });

  it("sends only the exact approved text", () => {
    const approved = approvePanelDraft({}, lead, DEMO_NOW);
    expect(canSendDraft(draftForLead(approved, lead, DEMO_NOW), lead)).toBe(true);
    const sent = sendPanelDraft(approved, lead, DEMO_NOW);
    expect(draftForLead(sent, lead, DEMO_NOW).status).toBe("sent");
  });

  it("editing approved text returns it to pending approval", () => {
    const approved = approvePanelDraft({}, lead, DEMO_NOW);
    const edited = editPanelDraft(approved, lead, "Hi Emma, updated wording.", DEMO_NOW);
    const draft = draftForLead(edited, lead, DEMO_NOW);
    expect(draft.status).toBe("pending_approval");
    expect(draft.decidedBy).toBeNull();
    expect(() => sendPanelDraft(edited, lead, DEMO_NOW)).toThrow(DraftError);
  });

  it("regenerates a fresh pending draft after rejection", () => {
    const rejected = rejectPanelDraft({}, lead, DEMO_NOW);
    const regenerated = regeneratePanelDraft(rejected, lead, DEMO_NOW + 1000);
    expect(draftForLead(regenerated, lead, DEMO_NOW).status).toBe("pending_approval");
  });

  it("keeps drafts separate per lead", () => {
    const other = createDemoLeads().find((item) => item.id === "demo-north-roofing");
    if (!other) throw new Error("seed lead missing");
    const approved = approvePanelDraft({}, lead, DEMO_NOW);
    expect(draftForLead(approved, other, DEMO_NOW).status).toBe("pending_approval");
    expect(canSendDraft(draftForLead(approved, lead, DEMO_NOW), other)).toBe(false);
  });
});
