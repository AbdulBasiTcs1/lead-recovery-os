import type { Lead } from "./types";

export const DEMO_NOW = Date.parse("2026-12-18T09:41:00.000Z");
const MINUTE = 60 * 1000;

export const DEMO_AGENCY_ID = "demo-agency";

export function clientIdForName(clientName: string): string {
  const slug = clientName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.length > 0 ? `client-${slug}` : "client-unknown";
}

function activeLead(
  partial: Omit<
    Lead,
    | "demo"
    | "sequenceStep"
    | "agencyId"
    | "clientId"
    | "recoveryRuleName"
    | "alertBeforeMinutes"
    | "maxRecoveryAttempts"
  > & { sequenceStep?: number },
): Lead {
  return {
    ...partial,
    agencyId: DEMO_AGENCY_ID,
    clientId: clientIdForName(partial.clientName),
    sequenceStep: partial.sequenceStep ?? 0,
    recoveryRuleName: null,
    alertBeforeMinutes: 3,
    maxRecoveryAttempts: null,
    demo: true,
  };
}

export function createDemoLeads(now: number = DEMO_NOW): Lead[] {
  const active: Lead[] = [
    activeLead({
      id: "demo-north-roofing",
      clientName: "North Roofing",
      leadName: "James L.",
      enquiry: "Roof repair estimate",
      source: "missed_call",
      sourceLabel: "Missed call",
      channelLabel: "Phone",
      owner: "James Miller",
      escalationTarget: "Operations Manager",
      status: "awaiting_response",
      receivedAt: now - 8 * MINUTE,
      deadlineAt: now - 3 * MINUTE,
      alertedAt: now - 7 * MINUTE,
      escalatedAt: now - 3 * MINUTE,
      recoverySentAt: null,
      respondedAt: null,
      bookedAt: null,
      messageDraft:
        "Hi James, thanks for calling North Roofing. Sorry we missed you. Would a roof inspection today at 14:00 or tomorrow at 10:00 work better?",
    }),
    activeLead({
      id: "demo-bright-dental",
      clientName: "Bright Dental",
      leadName: "Emma W.",
      enquiry: "Teeth whitening",
      source: "website_form",
      sourceLabel: "Website form",
      channelLabel: "SMS + Email",
      owner: "Sara Khan",
      escalationTarget: "Practice Manager",
      status: "awaiting_response",
      receivedAt: now - 2 * MINUTE - 49_000,
      deadlineAt: now + 2 * MINUTE + 11_000,
      alertedAt: now - 2 * MINUTE,
      escalatedAt: null,
      recoverySentAt: null,
      respondedAt: null,
      bookedAt: null,
      messageDraft:
        "Hi Emma, thanks for reaching out to Bright Dental. Sara can see you tomorrow at 10:00 or 14:30. Would either work?",
    }),
    activeLead({
      id: "demo-harbor-legal",
      clientName: "Harbor Legal",
      leadName: "Priya D.",
      enquiry: "Consultation request",
      source: "website_form",
      sourceLabel: "After hours form",
      channelLabel: "Email",
      owner: "Aisha Khan",
      escalationTarget: "Intake Lead",
      status: "awaiting_response",
      receivedAt: now - 2 * MINUTE,
      deadlineAt: now + 8 * MINUTE,
      alertedAt: now - MINUTE,
      escalatedAt: null,
      recoverySentAt: null,
      respondedAt: null,
      bookedAt: null,
      messageDraft:
        "Hi Priya, thanks for contacting Harbor Legal. We can offer a consultation tomorrow at 09:30 or 15:00. Which suits you best?",
    }),
    activeLead({
      id: "demo-glow-med-spa",
      clientName: "Glow Med Spa",
      leadName: "Alicia R.",
      enquiry: "Facial booking",
      source: "instagram_dm",
      sourceLabel: "Instagram DM",
      channelLabel: "Instagram",
      owner: "Sara Khan",
      escalationTarget: "Clinic Manager",
      status: "booked",
      receivedAt: now - 21 * MINUTE,
      deadlineAt: now - 16 * MINUTE,
      alertedAt: now - 20 * MINUTE,
      escalatedAt: null,
      recoverySentAt: now - 18 * MINUTE,
      respondedAt: now - 17 * MINUTE,
      bookedAt: now - 15 * MINUTE,
      sequenceStep: 1,
      messageDraft: "Hi Alicia, your facial is confirmed. We look forward to seeing you.",
    }),
  ];

  const responseSeconds = [90, 120, 150, 180, 200, 215, 225, 235, 264, 285, 300, 330, 360, 420, 480, 540, 600];
  const historical: Lead[] = responseSeconds.map((seconds, index) => {
    const receivedAt = now - (index + 2) * 6 * 60 * MINUTE;
    const booked = index < 10;
    return activeLead({
      id: `demo-history-${index + 1}`,
      clientName: ["Bright Dental", "North Roofing", "Harbor Legal", "Glow Med Spa"][index % 4] ?? "Demo Client",
      leadName: `Demo Lead ${index + 1}`,
      enquiry: "Demo enquiry",
      source: "manual_demo",
      sourceLabel: "Demo history",
      channelLabel: "Demo",
      owner: "Sara Khan",
      escalationTarget: "Practice Manager",
      status: booked ? "booked" : "replied",
      receivedAt,
      deadlineAt: receivedAt + 5 * MINUTE,
      alertedAt: receivedAt + 30_000,
      escalatedAt: null,
      recoverySentAt: receivedAt + 60_000,
      respondedAt: receivedAt + seconds * 1000,
      bookedAt: booked ? receivedAt + (seconds + 120) * 1000 : null,
      sequenceStep: 1,
      messageDraft: "Demo recovery message.",
    });
  });

  return [...active, ...historical];
}

export function isQueueLead(lead: Lead): boolean {
  return !lead.id.startsWith("demo-history-");
}
