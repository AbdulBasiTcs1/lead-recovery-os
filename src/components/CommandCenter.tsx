"use client";

import Link from "next/link";

import { useEffect, useMemo, useState } from "react";
import {
  approveRecoveryMessage,
  computeRecoveryMetrics,
  escalateLead,
  formatCountdown,
  formatDuration,
  getSlaStatus,
  secondsRemaining,
  transitionLead,
} from "../domain/recovery";
import { clientIdForName, createDemoLeads, DEMO_AGENCY_ID, DEMO_NOW, isQueueLead } from "../domain/seed";
import type { Lead, LeadStatus } from "../domain/types";
import { auditTimelineForLead } from "../domain/audit";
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
  type DraftPanelState,
} from "../domain/draft-panel";
import { DraftError } from "../domain/drafting";
import { ThemeToggle } from "./ThemeToggle";
import { AuthenticatedLeads } from "./AuthenticatedLeads";
import { WorkspaceSections } from "./WorkspaceSections";

type QueueFilter = "all" | "at_risk" | "breached" | "replied";

const FILTERS: readonly { id: QueueFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "at_risk", label: "At Risk" },
  { id: "breached", label: "Breached" },
  { id: "replied", label: "Replied" },
];

const NEW_LEAD_TEMPLATES = [
  {
    clientName: "Bright Dental",
    leadName: "Maya R.",
    enquiry: "Implant consultation",
    owner: "Sara Khan",
    escalationTarget: "Practice Manager",
  },
  {
    clientName: "North Roofing",
    leadName: "Owen P.",
    enquiry: "Emergency leak",
    owner: "James Miller",
    escalationTarget: "Operations Manager",
  },
  {
    clientName: "Harbor Legal",
    leadName: "Sofia N.",
    enquiry: "Family law consultation",
    owner: "Aisha Khan",
    escalationTarget: "Intake Lead",
  },
] as const;

function initials(name: string): string {
  return name
    .split(" ")
    .map((part) => part[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

function ageLabel(lead: Lead, now: number): string {
  const minutes = Math.max(0, Math.floor((now - lead.receivedAt) / 60_000));
  return minutes === 0 ? "just now" : `${minutes}m ago`;
}

function statusTone(lead: Lead, now: number): string {
  if (lead.status === "booked") return "booked";
  if (lead.status === "replied") return "replied";
  return getSlaStatus(lead, now);
}

function statusLabel(lead: Lead, now: number): string {
  if (lead.status === "booked") return "Booked";
  if (lead.status === "replied") return "Replied";
  if (lead.status === "lost") return "Lost";
  if (lead.status === "opted_out") return "Opted out";
  const sla = getSlaStatus(lead, now);
  if (sla === "breached") return "Breached";
  return `${Math.max(0, Math.ceil(secondsRemaining(lead, now) / 60))}m left`;
}

function progressPercent(lead: Lead, now: number): number {
  const total = Math.max(1, lead.deadlineAt - lead.receivedAt);
  const remaining = lead.deadlineAt - now;
  return Math.min(100, Math.max(0, (remaining / total) * 100));
}

function TimelineIcon({ step }: { step: number }) {
  const paths = [
    <path key="capture" d="M4 5h16v11H4zM4 16l4-4h8l4 4M9 20h6" />,
    <path key="alert" d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" />,
    <path key="escalate" d="M7 17V7M3 11l4-4 4 4M17 17V7M13 11l4-4 4 4" />,
    <path key="recover" d="m5 12 4 4L19 6" />,
    <path key="booked" d="M5 5h14v15H5zM5 10h14M8 3v4M16 3v4M9 15l2 2 4-4" />,
  ];
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      {paths[step]}
    </svg>
  );
}

export function CommandCenter() {
  const [leads, setLeads] = useState<Lead[]>(() => createDemoLeads());
  const [now, setNow] = useState(DEMO_NOW);
  const [selectedId, setSelectedId] = useState("demo-bright-dental");
  const [filter, setFilter] = useState<QueueFilter>("all");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [eventLog, setEventLog] = useState("Demo ready. Bright Dental needs a reply in 2m 11s.");
  const [newLeadCount, setNewLeadCount] = useState(0);
  const [draftPanel, setDraftPanel] = useState<DraftPanelState>({});

  useEffect(() => {
    const timer = window.setInterval(() => setNow((value) => value + 1000), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const queueLeads = useMemo(() => leads.filter(isQueueLead), [leads]);
  const selected = queueLeads.find((lead) => lead.id === selectedId) ?? queueLeads[0];
  const metrics = useMemo(() => computeRecoveryMetrics(leads, now), [leads, now]);

  const visibleQueue = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return queueLeads.filter((lead) => {
      const matchesQuery =
        normalizedQuery.length === 0 ||
        [lead.clientName, lead.leadName, lead.enquiry, lead.owner]
          .join(" ")
          .toLowerCase()
          .includes(normalizedQuery);
      if (!matchesQuery) return false;
      if (filter === "all") return true;
      if (filter === "replied") return lead.status === "replied" || lead.status === "booked";
      return getSlaStatus(lead, now) === filter;
    });
  }, [filter, now, query, queueLeads]);

  if (!selected) {
    return (
      <main className="command-main">
        <h1>Lead Recovery OS</h1>
        <p>No demo leads are available.</p>
      </main>
    );
  }

  const currentLead: Lead = selected;
  const selectedSla = getSlaStatus(selected, now);
  const selectedDraft = (() => {
    try {
      return draftForLead(draftPanel, selected, now);
    } catch {
      return null;
    }
  })();
  const draftSendable = selectedDraft !== null && canSendDraft(selectedDraft, selected);
  const timelineSteps = [
    { label: "Capture", detail: "Missed lead detected", time: "0s", done: true },
    { label: "Alert", detail: "Owner notified", time: selected.alertedAt ? "12s" : "Pending", done: selected.alertedAt !== null },
    {
      label: "Escalate",
      detail: `No reply to ${selected.escalationTarget}`,
      time: selected.escalatedAt ? "Done" : formatCountdown(secondsRemaining(selected, now)),
      done: selected.escalatedAt !== null,
    },
    {
      label: "Recover",
      detail: "Approved reply sent",
      time: selected.recoverySentAt ? "Sent" : "Ready",
      done: selected.recoverySentAt !== null,
    },
    {
      label: "Booked",
      detail: "Appointment confirmed",
      time: selected.bookedAt ? "Confirmed" : "Next",
      done: selected.bookedAt !== null,
    },
  ];
  const currentStep = timelineSteps.findIndex((step) => !step.done);

  function updateLead(id: string, updater: (lead: Lead) => Lead) {
    setLeads((current) => current.map((lead) => (lead.id === id ? updater(lead) : lead)));
  }

  function selectLead(lead: Lead) {
    setSelectedId(lead.id);
    setEditing(false);
    setDraft("");
    setEventLog(`${lead.clientName} selected. Owner ${lead.owner}. ${statusLabel(lead, now)}.`);
  }

  function runDraftAction(action: () => DraftPanelState, message: string) {
    try {
      setDraftPanel(action());
      setEventLog(message);
    } catch (error) {
      setEventLog(error instanceof DraftError ? error.message : "Draft action failed.");
    }
  }

  function approveDraft() {
    runDraftAction(
      () => approvePanelDraft(draftPanel, currentLead, now),
      `Exact draft text approved for ${currentLead.clientName}. It can now be sent.`,
    );
  }

  function rejectDraft() {
    runDraftAction(
      () => rejectPanelDraft(draftPanel, currentLead, now),
      `Draft rejected for ${currentLead.clientName}. Nothing was sent.`,
    );
  }

  function regenerateDraft() {
    runDraftAction(
      () => regeneratePanelDraft(draftPanel, currentLead, now),
      `Fresh template draft created for ${currentLead.clientName}. Approval required again.`,
    );
  }

  function saveDraftEdit() {
    runDraftAction(
      () => editPanelDraft(draftPanel, currentLead, draft, now),
      "Edited draft saved. Approval reset, the new exact text needs approval.",
    );
    setEditing(false);
  }

  function approveAndSend() {
    try {
      setDraftPanel(sendPanelDraft(draftPanel, currentLead, now));
    } catch (error) {
      setEventLog(
        error instanceof DraftError
          ? `${error.message}. Approve the exact draft text first.`
          : "Send failed.",
      );
      return;
    }
    updateLead(currentLead.id, (lead) => approveRecoveryMessage(lead, now));
    setEditing(false);
    setEventLog(`Approved recovery message sent in demo for ${currentLead.clientName}. Proof logged.`);
  }

  function markStatus(status: LeadStatus) {
    updateLead(currentLead.id, (lead) => transitionLead(lead, status, now));
    setEventLog(`${currentLead.clientName} marked ${status.replace("_", " ")}. Sequence stopped.`);
  }

  function simulateNewLead() {
    const template = NEW_LEAD_TEMPLATES[newLeadCount % NEW_LEAD_TEMPLATES.length] ?? NEW_LEAD_TEMPLATES[0];
    const id = `demo-simulated-${newLeadCount + 1}`;
    const lead: Lead = {
      id,
      agencyId: DEMO_AGENCY_ID,
      clientId: clientIdForName(template.clientName),
      clientName: template.clientName,
      leadName: template.leadName,
      enquiry: template.enquiry,
      source: "website_form",
      sourceLabel: "Website form",
      channelLabel: "SMS + Email",
      owner: template.owner,
      escalationTarget: template.escalationTarget,
      status: "awaiting_response",
      receivedAt: now,
      deadlineAt: now + 5 * 60_000,
      alertedAt: now,
      escalatedAt: null,
      recoverySentAt: null,
      respondedAt: null,
      bookedAt: null,
      sequenceStep: 0,
      recoveryRuleName: null,
      alertBeforeMinutes: 3,
      maxRecoveryAttempts: null,
      messageDraft: `Hi ${template.leadName.split(" ")[0]}, thanks for contacting ${template.clientName}. We can confirm the next step today. Would a short call now work?`,
      demo: true,
    };
    setLeads((current) => [lead, ...current]);
    setNewLeadCount((count) => count + 1);
    setSelectedId(id);
    setFilter("all");
    setEventLog(`New demo lead captured for ${template.clientName}. ${template.owner} alerted.`);
  }

  function advanceTime() {
    const nextNow = now + 3 * 60_000;
    setNow(nextNow);
    setLeads((current) =>
      current.map((lead) =>
        isQueueLead(lead) && lead.status === "awaiting_response" && nextNow >= lead.deadlineAt && lead.escalatedAt === null
          ? escalateLead(lead, nextNow)
          : lead,
      ),
    );
    setEventLog("Demo clock advanced 3 minutes. Breached leads escalated automatically.");
  }

  function escalateSelected() {
    updateLead(currentLead.id, (lead) => escalateLead(lead, now));
    setEventLog(`${currentLead.clientName} escalated to ${currentLead.escalationTarget}.`);
  }

  function resetDemo() {
    setLeads(createDemoLeads());
    setNow(DEMO_NOW);
    setSelectedId("demo-bright-dental");
    setFilter("all");
    setQuery("");
    setEditing(false);
    setDraftPanel({});
    setNewLeadCount(0);
    setEventLog("Demo reset. Bright Dental needs a reply in 2m 11s.");
  }

  return (
    <div className="app-shell">
      <header className="site-header">
        <a className="brand" href="#overview" aria-label="Lead Recovery OS home">
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24">
              <path d="M9 14 4 9l5-5" />
              <path d="M4 9h10a6 6 0 0 1 0 12h-3" />
            </svg>
          </span>
          Lead Recovery OS
        </a>

        <nav className="main-nav" aria-label="Primary">
          <a href="#overview" aria-current="page">Overview</a>
          <a href="#queue">Queue</a>
          <a href="#workspace">Clients</a>
          <a href="#workspace">Proof</a>
          <a href="#demo">Demo Workspace</a>
        </nav>

        <div className="header-actions">
          <label className="search-box">
            <span className="sr-only">Search leads</span>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search"
            />
          </label>
          <button type="button" className="icon-button" aria-label={`${metrics.breached} breached leads need attention`}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" />
            </svg>
            {metrics.breached > 0 ? <span className="notification-dot" aria-hidden="true" /> : null}
          </button>
          <ThemeToggle />
          <Link className="sign-in-link" href="/login">Sign in</Link>
        </div>
      </header>

      <main className="command-main" id="overview">
        <div className="command-grid">
          <section aria-labelledby="hero-heading">
            <p className="eyebrow">Lead Recovery OS</p>
            <h1 className="hero-title" id="hero-heading">Leads do<br />not wait.</h1>
            <p className="hero-copy">
              Every missed call, form and DM enters one queue. We alert, escalate and recover it before your competitor does.
            </p>
            <a className="blue-link" href="#queue">View recovery queue <span aria-hidden="true">→</span></a>
            <p className="demo-note">Demo workspace. Sample leads only, no customer results.</p>
          </section>

          <section aria-labelledby="timeline-heading">
            <div className="timeline-head">
              <h2 className="section-kicker" id="timeline-heading">Recovery Timeline</h2>
              <span className="live-label">Live demo</span>
            </div>
            <div className="timeline">
              {timelineSteps.map((step, index) => (
                <article
                  className="timeline-step"
                  data-state={step.done ? "done" : index === currentStep ? "current" : "pending"}
                  key={step.label}
                >
                  <span className="timeline-icon"><TimelineIcon step={index} /></span>
                  <h3>{step.label}</h3>
                  <p>{step.detail}</p>
                  <time>{step.time}</time>
                </article>
              ))}
            </div>

            <article className="selected-summary" aria-label="Selected lead summary">
              <div className="selected-summary-top">
                <div className="client-identity">
                  <span className="client-initials" aria-hidden="true">{initials(selected.clientName)}</span>
                  <div>
                    <h2>{selected.clientName}</h2>
                    <p>New enquiry: {selected.enquiry}</p>
                  </div>
                </div>
                <div className="response-within">
                  <span>{selectedSla === "breached" ? "Deadline breached" : "Response within"}</span>
                  <strong>{formatCountdown(secondsRemaining(selected, now))}</strong>
                  <div className="progress-track" aria-hidden="true">
                    <div className="progress-fill" style={{ width: `${progressPercent(selected, now)}%` }} />
                  </div>
                </div>
              </div>
              <dl className="summary-facts">
                <div>
                  <dt><span>Source</span></dt>
                  <dd><strong>{selected.sourceLabel}</strong></dd>
                </div>
                <div>
                  <dt><span>Lead</span></dt>
                  <dd><strong>{selected.leadName} · {ageLabel(selected, now)}</strong></dd>
                </div>
                <div>
                  <dt><span>Channel</span></dt>
                  <dd><strong>{selected.channelLabel}</strong></dd>
                </div>
              </dl>
            </article>
          </section>

          <section className="queue-card" id="queue" aria-labelledby="queue-heading">
            <div className="queue-head">
              <h2 id="queue-heading">Recovery Queue</h2>
              <span className="waiting-pill">{queueLeads.filter((lead) => lead.status === "awaiting_response").length} waiting</span>
            </div>
            <div className="queue-filters" aria-label="Filter recovery queue">
              {FILTERS.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  aria-pressed={filter === item.id}
                  onClick={() => setFilter(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>
            {visibleQueue.length > 0 ? (
              <ul className="queue-list">
                {visibleQueue.map((lead) => (
                  <li className="queue-item" key={lead.id}>
                    <button
                      type="button"
                      className="queue-button"
                      aria-current={lead.id === selected.id}
                      onClick={() => selectLead(lead)}
                    >
                      <span className="queue-dot" data-tone={statusTone(lead, now)} aria-hidden="true" />
                      <span>
                        <span className="queue-client">{lead.clientName}</span>
                        <span className="queue-meta">{lead.sourceLabel} · {ageLabel(lead, now)} · {lead.owner}</span>
                      </span>
                      <span className="queue-time">
                        <span className="status-pill" data-tone={statusTone(lead, now)}>{statusLabel(lead, now)}</span>
                        <span className="progress-track" aria-hidden="true">
                          <span className="progress-fill" style={{ display: "block", width: `${progressPercent(lead, now)}%` }} />
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="queue-empty">No demo leads match this filter.</p>
            )}
            <div className="queue-foot">
              <span>Sorted by urgency</span>
              <a href="#proof">View proof →</a>
            </div>
          </section>
        </div>

        <section className="demo-strip" id="demo" aria-labelledby="demo-heading">
          <h2 className="demo-strip-label" id="demo-heading">Demo Simulator</h2>
          <div className="demo-actions">
            <button type="button" onClick={simulateNewLead}>Simulate new lead</button>
            <button type="button" onClick={advanceTime}>Advance 3 minutes</button>
            <button type="button" onClick={escalateSelected} disabled={selected.escalatedAt !== null || selected.status !== "awaiting_response"}>Escalate selected</button>
            <button type="button" onClick={approveAndSend} disabled={!draftSendable}>Send approved recovery</button>
            <button type="button" onClick={() => markStatus("booked")} disabled={selected.status === "booked"}>Book selected</button>
            <button type="button" onClick={resetDemo}>Reset demo</button>
          </div>
          <p className="event-log" aria-live="polite">{eventLog}</p>
        </section>

        <div className="bottom-grid" id="proof">
          <section className="metrics" aria-label="Demo recovery proof metrics">
            <article className="metric">
              <p className="metric-label">Recovered</p>
              <p className="metric-value">{metrics.recovered}</p>
              <p className="metric-note">Demo sample</p>
            </article>
            <article className="metric">
              <p className="metric-label">Booked</p>
              <p className="metric-value">{metrics.booked}</p>
              <p className="metric-note">Demo sample</p>
            </article>
            <article className="metric">
              <p className="metric-label">Median Response</p>
              <p className="metric-value">{metrics.medianResponseSeconds === null ? "No data" : formatDuration(metrics.medianResponseSeconds)}</p>
              <p className="metric-note">Demo sample</p>
            </article>
          </section>

          <section className="inspector-card" aria-labelledby="inspector-heading">
            <article className="inspector-section">
              <p className="section-kicker">Inspector</p>
              <h2 id="inspector-heading" style={{ marginTop: 12 }}>{selected.clientName}</h2>
              <p className="inspector-subtitle">{selected.sourceLabel} · {selected.leadName}</p>
              <div className="inspector-facts">
                <div>
                  <span className="fact-label">Owner</span>
                  <span className="owner-row"><span className="avatar" aria-hidden="true">{initials(selected.owner)}</span>{selected.owner}</span>
                </div>
                <div>
                  <span className="fact-label">Deadline</span>
                  <p className="deadline-value">{formatCountdown(secondsRemaining(selected, now))}</p>
                  <div className="progress-track" aria-hidden="true">
                    <div className="progress-fill" style={{ width: `${progressPercent(selected, now)}%` }} />
                  </div>
                </div>
                <div>
                  <span className="fact-label">Escalation</span>
                  <strong>{selected.escalationTarget}</strong>
                </div>
                <div>
                  <span className="fact-label">Status</span>
                  <strong>{statusLabel(selected, now)}</strong>
                </div>
              </div>
            </article>

            <article className="inspector-section">
              <p className="section-kicker">Draft Reply</p>
              {selectedDraft ? (
                <p className="draft-meta">
                  <span className="status-pill" data-tone={selectedDraft.status === "approved" || selectedDraft.status === "sent" ? "booked" : selectedDraft.status === "rejected" ? "breached" : "at_risk"}>
                    {draftStatusLabel(selectedDraft)}
                  </span>
                  <span>{draftOriginLabel(selectedDraft)}. Approved facts only.</span>
                </p>
              ) : (
                <p className="draft-meta">Drafting is closed for this lead status.</p>
              )}
              <div className="draft-box" style={{ marginTop: 16 }}>
                {editing ? (
                  <label>
                    <span className="sr-only">Edit recovery message</span>
                    <textarea value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={1000} />
                  </label>
                ) : (
                  (selectedDraft?.body ?? selected.messageDraft)
                )}
              </div>
              {selected.recoverySentAt ? <p className="send-note">Recovery message sent in demo. Sequence step {selected.sequenceStep}.</p> : null}
              <p className="section-kicker audit-heading">Audit Timeline</p>
              <ol className="audit-list">
                {auditTimelineForLead(selected, now).map((event) => (
                  <li key={event.id}>
                    <span>{event.detail}</span>
                    <time>{new Date(event.at).toISOString().slice(11, 16)} UTC</time>
                  </li>
                ))}
              </ol>
            </article>

            <article className="inspector-section">
              <button
                type="button"
                className="approve-button"
                onClick={approveAndSend}
                disabled={!draftSendable || editing}
              >
                Send approved text <span aria-hidden="true">→</span>
              </button>
              <div className="inspector-actions">
                <button type="button" className="text-action" onClick={approveDraft} disabled={!selectedDraft || selectedDraft.status !== "pending_approval" || editing}>
                  Approve exact text
                </button>
                <button type="button" className="text-action" onClick={rejectDraft} disabled={!selectedDraft || selectedDraft.status !== "pending_approval" || editing}>
                  Reject draft
                </button>
                {selectedDraft?.status === "rejected" ? (
                  <button type="button" className="text-action" onClick={regenerateDraft}>
                    New template draft
                  </button>
                ) : null}
                {editing ? (
                  <button type="button" className="text-action" onClick={saveDraftEdit} disabled={draft.trim().length === 0}>
                    Save edit, reset approval
                  </button>
                ) : null}
                <button
                  type="button"
                  className="text-action"
                  disabled={!selectedDraft || selectedDraft.status === "sent" || selectedDraft.status === "rejected"}
                  onClick={() => {
                    setDraft(selectedDraft?.body ?? "");
                    setEditing((value) => !value);
                  }}
                >
                  {editing ? "Cancel edit" : "Edit message"}
                </button>
                <button type="button" className="text-action" onClick={() => markStatus("replied")} disabled={selected.status !== "awaiting_response"}>Mark replied</button>
                <button type="button" className="text-action" onClick={() => markStatus("booked")} disabled={selected.status === "booked" || selected.status === "lost" || selected.status === "opted_out"}>Mark booked</button>
                <button type="button" className="text-action" onClick={() => markStatus("lost")} disabled={selected.status === "lost" || selected.status === "booked" || selected.status === "opted_out"}>Mark lost</button>
              </div>
              <p className="send-note">Human approval of the exact text is required before sending. Editing resets approval. Demo only, no message leaves this browser.</p>
            </article>
          </section>
        </div>

        <AuthenticatedLeads />

        <WorkspaceSections leads={leads} now={now} />
      </main>
    </div>
  );
}
