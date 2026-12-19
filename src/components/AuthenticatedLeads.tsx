"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  applyCreatedLead,
  applyUpdatedLead,
  authenticatedLeadStatusLabel,
  authenticatedLeadsState,
  availableLeadActions,
  leadActionErrorMessage,
  manualLeadErrorMessage,
  parseCreatedLead,
  parseUpdatedLead,
  validateManualLeadForm,
  type ManualLeadFormValues,
  type AuthenticatedLeadsState,
  type LeadActionStatus,
} from "../domain/authenticated-leads";
import { parseApiErrorCode } from "../domain/login-form";
import {
  buildProofReport,
  proofMedianLabel,
  proofPercentLabel,
} from "../domain/proof-report";
import {
  parseQueuedAlertsBody,
  parseSweepRun,
  queuedAlertKindLabel,
  queuedAlertStatusLabel,
  sweepErrorMessage,
  sweepSummaryMessage,
  type QueuedAlert,
} from "../domain/sweep-panel";

/**
 * Live agency leads from GET /api/leads. Scope comes from the verified
 * session cookie on the server, never from this component. Signed out,
 * not configured, forbidden, empty and error states are all shown
 * honestly instead of falling back to demo data.
 */
export function AuthenticatedLeads() {
  const [state, setState] = useState<AuthenticatedLeadsState>({ kind: "checking" });
  const [now, setNow] = useState(() => Date.now());
  const [busyLeadId, setBusyLeadId] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [form, setForm] = useState<ManualLeadFormValues>({
    clientName: "",
    leadName: "",
    enquiry: "",
    owner: "",
    escalationTarget: "",
    slaMinutes: "5",
  });
  const [formErrors, setFormErrors] = useState<
    Readonly<Partial<Record<keyof ManualLeadFormValues, string>>>
  >({});
  const [creating, setCreating] = useState(false);
  const [createKey, setCreateKey] = useState<string | null>(null);
  const [queuedAlerts, setQueuedAlerts] = useState<readonly QueuedAlert[] | null>(null);
  const [sweeping, setSweeping] = useState(false);
  const [sweepMessage, setSweepMessage] = useState<string | null>(null);

  const fetchLeads = useCallback(async (): Promise<AuthenticatedLeadsState> => {
    try {
      const response = await fetch("/api/leads", {
        headers: { accept: "application/json" },
        cache: "no-store",
      });
      const body: unknown = await response.json().catch(() => null);
      return authenticatedLeadsState(response.status, body, parseApiErrorCode(body));
    } catch {
      return { kind: "error" };
    }
  }, []);

  const load = useCallback(async () => {
    setState({ kind: "checking" });
    const next = await fetchLeads();
    setNow(Date.now());
    setState(next);
  }, [fetchLeads]);

  const updateLeadStatus = useCallback(
    async (leadId: string, leadName: string, status: LeadActionStatus) => {
      setBusyLeadId(leadId);
      setActionMessage(null);
      try {
        const response = await fetch(`/api/leads/${encodeURIComponent(leadId)}`, {
          method: "PATCH",
          headers: { accept: "application/json", "content-type": "application/json" },
          cache: "no-store",
          body: JSON.stringify({ status }),
        });
        const body: unknown = await response.json().catch(() => null);
        const updated = response.status === 200 ? parseUpdatedLead(body) : null;
        if (updated === null) {
          setActionMessage(leadActionErrorMessage(response.status, parseApiErrorCode(body)));
          return;
        }
        setNow(Date.now());
        setState((current) =>
          current.kind === "ready"
            ? { kind: "ready", leads: applyUpdatedLead(current.leads, updated) }
            : current,
        );
        setActionMessage(`${leadName} marked ${status}.`);
      } catch {
        setActionMessage(leadActionErrorMessage(0, null));
      } finally {
        setBusyLeadId(null);
      }
    },
    [],
  );

  const createLead = useCallback(async () => {
    const checked = validateManualLeadForm(form);
    if (!checked.ok) {
      setFormErrors(checked.errors);
      return;
    }
    setFormErrors({});
    setCreating(true);
    setActionMessage(null);
    // One idempotency key per intended lead: a retried submit after a
    // network failure returns the same lead instead of a duplicate.
    const key = createKey ?? crypto.randomUUID();
    setCreateKey(key);
    try {
      const response = await fetch("/api/leads", {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "idempotency-key": key,
        },
        cache: "no-store",
        body: JSON.stringify(checked.payload),
      });
      const body: unknown = await response.json().catch(() => null);
      const created =
        response.status === 201 || response.status === 200 ? parseCreatedLead(body) : null;
      if (created === null) {
        setActionMessage(manualLeadErrorMessage(response.status, parseApiErrorCode(body)));
        return;
      }
      setCreateKey(null);
      setForm({
        clientName: "",
        leadName: "",
        enquiry: "",
        owner: "",
        escalationTarget: "",
        slaMinutes: "5",
      });
      setNow(Date.now());
      setState((current) =>
        current.kind === "ready"
          ? { kind: "ready", leads: applyCreatedLead(current.leads, created) }
          : current,
      );
      setActionMessage(`${created.leadName} added for ${created.clientName}. Timer started.`);
    } catch {
      setActionMessage(manualLeadErrorMessage(0, null));
    } finally {
      setCreating(false);
    }
  }, [createKey, form]);

  const loadQueuedAlerts = useCallback(async () => {
    try {
      const response = await fetch("/api/jobs/escalation-sweep", {
        headers: { accept: "application/json" },
        cache: "no-store",
      });
      const body: unknown = await response.json().catch(() => null);
      const alerts = response.status === 200 ? parseQueuedAlertsBody(body) : null;
      if (alerts !== null) {
        setQueuedAlerts(alerts);
      }
    } catch {
      // The panel keeps its last honest state; the run button reports errors.
    }
  }, []);

  const runSweep = useCallback(async () => {
    setSweeping(true);
    setSweepMessage(null);
    try {
      const response = await fetch("/api/jobs/escalation-sweep", {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({}),
      });
      const body: unknown = await response.json().catch(() => null);
      const summary = response.status === 200 ? parseSweepRun(body) : null;
      if (summary === null) {
        setSweepMessage(sweepErrorMessage(response.status, parseApiErrorCode(body)));
        return;
      }
      setQueuedAlerts(summary.queuedAlerts);
      setSweepMessage(sweepSummaryMessage(summary));
      // Refresh the queue so escalated leads show their new state.
      const next = await fetchLeads();
      setNow(Date.now());
      if (next.kind === "ready") {
        setState(next);
      }
    } catch {
      setSweepMessage(sweepErrorMessage(0, null));
    } finally {
      setSweeping(false);
    }
  }, [fetchLeads]);

  useEffect(() => {
    let cancelled = false;
    async function checkLeads() {
      const next = await fetchLeads();
      if (!cancelled) {
        setNow(Date.now());
        setState(next);
        if (next.kind === "ready") {
          void loadQueuedAlerts();
        }
      }
    }
    void checkLeads();
    return () => {
      cancelled = true;
    };
  }, [fetchLeads, loadQueuedAlerts]);

  const proofReport =
    state.kind === "ready" && state.leads.length > 0
      ? buildProofReport(state.leads, now)
      : null;
  const proofFacts: readonly (readonly [string, string])[] = proofReport
    ? [
        ["Leads", String(proofReport.total)],
        ["Waiting", String(proofReport.waiting)],
        ["Breached now", String(proofReport.breachedNow)],
        ["Missed deadline", String(proofReport.missedDeadline)],
        ["Replied", String(proofReport.replied)],
        ["Booked", String(proofReport.booked)],
        ["Escalated", String(proofReport.escalated)],
        ["Lost", String(proofReport.lost)],
      ]
    : [];

  return (
    <section className="workspace-card" id="agency-leads" aria-labelledby="agency-leads-heading">
      <div className="workspace-head">
        <div>
          <p className="section-kicker">Agency Leads</p>
          <h2 id="agency-leads-heading">Your live queue.</h2>
          <p className="workspace-copy">
            Leads for your signed in agency, from your webhook or added manually. This list never mixes
            with the demo sample above.
          </p>
        </div>
        <button type="button" className="text-action" onClick={() => void load()}>
          Refresh
        </button>
      </div>

      <div aria-live="polite">
        {state.kind === "checking" ? (
          <p className="workspace-copy" style={{ marginTop: 24 }}>Checking your session and loading leads.</p>
        ) : null}
        {state.kind === "signed_out" ? (
          <p className="workspace-copy" style={{ marginTop: 24 }}>
            Sign in to see your agency leads. <Link className="blue-link" href="/login">Sign in</Link>
          </p>
        ) : null}
        {state.kind === "not_configured" ? (
          <p className="workspace-copy" style={{ marginTop: 24 }}>
            Sign in is not configured on this deployment yet, so live leads cannot be shown. The
            demo workspace above stays open.
          </p>
        ) : null}
        {state.kind === "forbidden" ? (
          <p className="workspace-copy" style={{ marginTop: 24 }}>
            Your role cannot read the agency lead list. Ask an agency admin for operator access.
          </p>
        ) : null}
        {state.kind === "error" ? (
          <p className="workspace-copy" style={{ marginTop: 24 }}>
            Live leads could not be loaded. Check your connection, then refresh.
          </p>
        ) : null}
        {state.kind === "ready" && state.leads.length === 0 ? (
          <p className="workspace-copy" style={{ marginTop: 24 }}>
            No leads yet for your agency. Add one manually below, or new webhook leads will appear here, waiting leads first.
          </p>
        ) : null}
        {state.kind === "ready" ? (
          <form
            className="manual-lead-form"
            aria-labelledby="manual-lead-heading"
            onSubmit={(event) => {
              event.preventDefault();
              void createLead();
            }}
          >
            <h3 id="manual-lead-heading">Add a lead manually</h3>
            <p className="workspace-copy">
              For phone and walk in enquiries. The response timer starts when you save.
            </p>
            <div className="manual-lead-grid">
              {(
                [
                  ["clientName", "Client name", "Bright Dental"],
                  ["leadName", "Lead name", "Emma W."],
                  ["enquiry", "Enquiry", "Teeth whitening"],
                  ["owner", "Owner", "Sara Khan"],
                  ["escalationTarget", "Escalation target", "Practice Manager"],
                  ["slaMinutes", "Response target, minutes", "5"],
                ] as const
              ).map(([field, label, placeholder]) => (
                <div className="login-field" key={field}>
                  <label htmlFor={`manual-${field}`}>{label}</label>
                  <input
                    id={`manual-${field}`}
                    name={field}
                    type={field === "slaMinutes" ? "number" : "text"}
                    min={field === "slaMinutes" ? 1 : undefined}
                    max={field === "slaMinutes" ? 1440 : undefined}
                    autoComplete="off"
                    placeholder={placeholder}
                    value={form[field]}
                    aria-invalid={formErrors[field] ? true : undefined}
                    aria-describedby={formErrors[field] ? `manual-${field}-error` : undefined}
                    onChange={(event) =>
                      setForm((current) => ({ ...current, [field]: event.target.value }))
                    }
                  />
                  {formErrors[field] ? (
                    <p className="login-field-error" id={`manual-${field}-error`}>
                      {formErrors[field]}
                    </p>
                  ) : null}
                </div>
              ))}
            </div>
            <button type="submit" className="manual-lead-submit" disabled={creating}>
              {creating ? "Adding lead" : "Add lead and start timer"}
            </button>
          </form>
        ) : null}
        {state.kind === "ready" ? (
          <div className="sweep-panel" aria-labelledby="sweep-heading">
            <h3 id="sweep-heading">Response timer check</h3>
            <p className="workspace-copy">
              Checks every waiting lead against its response deadline. Owners near the deadline
              are alerted, breached leads escalate to their escalation target, and booked, replied,
              lost and opted out leads are left alone. No message provider is connected yet, so
              alerts are queued here honestly instead of being sent.
            </p>
            <button
              type="button"
              className="manual-lead-submit"
              disabled={sweeping}
              onClick={() => void runSweep()}
            >
              {sweeping ? "Checking timers" : "Run timer check now"}
            </button>
            {sweepMessage ? (
              <p className="workspace-copy" style={{ marginTop: 16 }} role="status">
                {sweepMessage}
              </p>
            ) : null}
            {queuedAlerts !== null && queuedAlerts.length === 0 ? (
              <p className="workspace-copy" style={{ marginTop: 16 }}>
                No queued alerts. Run the timer check after a deadline passes and the escalation
                alert will appear here.
              </p>
            ) : null}
            {queuedAlerts !== null && queuedAlerts.length > 0 ? (
              <ul className="queued-alerts">
                {queuedAlerts.map((alert) => (
                  <li key={alert.id}>
                    <div>
                      <strong>{queuedAlertKindLabel(alert.kind)}</strong> for {alert.recipient}
                      <span>{alert.subject}</span>
                    </div>
                    <span className="status-pill" data-tone="at_risk">
                      {queuedAlertStatusLabel(alert.status)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
        {state.kind === "ready" ? (
          <div className="proof-panel" aria-labelledby="live-proof-heading">
            <h3 id="live-proof-heading">Live proof report</h3>
            <p className="workspace-copy">
              Counted only from the leads in your queue above, never from demo sample data.
              There is no date range filter yet, so this covers every lead currently stored for
              your agency.
            </p>
            {state.leads.length === 0 ? (
              <p className="workspace-copy" style={{ marginTop: 16 }}>
                No leads yet, so there is nothing to prove. Add a lead or send a webhook lead
                and the counts will appear here.
              </p>
            ) : (
              <>
                {proofReport ? (
                  <>
                    <dl className="workspace-facts">
                      {proofFacts.map(([label, value]) => (
                        <div key={label}>
                          <dt>{label}</dt>
                          <dd>{value}</dd>
                        </div>
                      ))}
                    </dl>
                    <p className="workspace-copy" style={{ marginTop: 16 }}>
                      Median first response {proofMedianLabel(proofReport.medianResponseSeconds)}.
                      Answered within target {proofReport.respondedWithinTarget} of{" "}
                      {proofReport.responded} responses (
                      {proofPercentLabel(proofReport.withinTargetPercent)}). Booked{" "}
                      {proofReport.booked} of {proofReport.total} leads (
                      {proofPercentLabel(proofReport.bookedPercent)}).
                    </p>
                    <div className="proof-table-wrap" style={{ marginTop: 16 }}>
                      <table className="proof-table">
                        <caption>Live proof by client location</caption>
                        <thead>
                          <tr>
                            <th scope="col">Client</th>
                            <th scope="col">Leads</th>
                            <th scope="col">Waiting</th>
                            <th scope="col">Breached</th>
                            <th scope="col">Replied</th>
                            <th scope="col">Booked</th>
                            <th scope="col">Lost</th>
                            <th scope="col">Escalated</th>
                            <th scope="col">Median response</th>
                          </tr>
                        </thead>
                        <tbody>
                          {proofReport.clients.map((row) => (
                            <tr key={row.clientName}>
                              <th scope="row">{row.clientName}</th>
                              <td>{row.total}</td>
                              <td>{row.waiting}</td>
                              <td>{row.breachedNow}</td>
                              <td>{row.replied}</td>
                              <td>{row.booked}</td>
                              <td>{row.lost}</td>
                              <td>{row.escalated}</td>
                              <td>{proofMedianLabel(row.medianResponseSeconds)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                ) : null}
              </>
            )}
          </div>
        ) : null}
        {actionMessage ? (
          <p className="workspace-copy" style={{ marginTop: 24 }} role="status">
            {actionMessage}
          </p>
        ) : null}
        {state.kind === "ready" && state.leads.length > 0 ? (
          <div className="workspace-grid" style={{ marginTop: 24 }}>
            {state.leads.map((lead) => (
              <article className="workspace-item" key={lead.id}>
                <h3>{lead.clientName}</h3>
                <p>
                  <strong>{lead.leadName}</strong>
                  {lead.enquiry ? ` · ${lead.enquiry}` : ""}
                </p>
                <p>
                  {lead.sourceLabel} · received{" "}
                  {new Date(lead.receivedAt).toLocaleString([], {
                    day: "numeric",
                    month: "short",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </p>
                <p>
                  <span
                    className="status-pill"
                    data-tone={
                      lead.status === "booked" || lead.status === "replied"
                        ? "booked"
                        : now >= lead.deadlineAt && lead.status === "awaiting_response"
                          ? "breached"
                          : "at_risk"
                    }
                  >
                    {authenticatedLeadStatusLabel(lead, now)}
                  </span>{" "}
                  {lead.escalatedAt !== null ? (
                    <span className="status-pill" data-tone="breached">
                      Escalated to {lead.escalationTarget}
                    </span>
                  ) : null}{" "}
                  {lead.demo ? <span className="status-pill">Demo</span> : null}
                </p>
                {availableLeadActions(lead).length > 0 ? (
                  <div className="lead-actions">
                    {availableLeadActions(lead).map((action) => (
                      <button
                        key={action.status}
                        type="button"
                        className="text-action"
                        disabled={busyLeadId === lead.id}
                        aria-label={`${action.label} for ${lead.leadName}`}
                        onClick={() =>
                          void updateLeadStatus(lead.id, lead.leadName, action.status)
                        }
                      >
                        {busyLeadId === lead.id ? "Saving" : action.label}
                      </button>
                    ))}
                  </div>
                ) : null}
              </article>
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}
