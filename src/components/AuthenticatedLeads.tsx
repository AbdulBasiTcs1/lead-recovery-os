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
import {
  applyCreatedClient,
  clientErrorMessage,
  parseClientsBody,
  parseCreatedClient,
  validateClientForm,
  type ClientFormValues,
  type ClientLocation,
} from "../domain/clients";
import {
  applyLeadSource,
  leadSourceErrorMessage,
  leadSourceKindLabel,
  leadSourceStatusLabel,
  LEAD_SOURCE_KINDS,
  parseCreatedLeadSource,
  parseLeadSourcesBody,
  parseRevokedLeadSource,
  validateLeadSourceForm,
  type LeadSource,
  type LeadSourceFormValues,
} from "../domain/lead-sources";
import { parseApiErrorCode } from "../domain/login-form";
import {
  buildProofReport,
  proofMedianLabel,
  proofPercentLabel,
} from "../domain/proof-report";
import {
  parseQueuedAlertsBody,
  parseSweepRun,
  parseSweepSchedule,
  queuedAlertKindLabel,
  queuedAlertStatusLabel,
  sweepErrorMessage,
  sweepScheduleMessage,
  sweepSummaryMessage,
  type QueuedAlert,
  type SweepSchedule,
} from "../domain/sweep-panel";
import { AuditPanel } from "./AuditPanel";
import { RulesPanel } from "./RulesPanel";
import { TeamPanel } from "./TeamPanel";
import { TemplatesPanel } from "./TemplatesPanel";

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
  const [clients, setClients] = useState<readonly ClientLocation[] | null>(null);
  const [clientForm, setClientForm] = useState<ClientFormValues>({
    name: "",
    defaultOwner: "",
    escalationTarget: "",
    slaMinutes: "5",
  });
  const [clientFormErrors, setClientFormErrors] = useState<
    Readonly<Partial<Record<keyof ClientFormValues, string>>>
  >({});
  const [creatingClient, setCreatingClient] = useState(false);
  const [clientMessage, setClientMessage] = useState<string | null>(null);
  const [sources, setSources] = useState<readonly LeadSource[] | null>(null);
  const [sourceForm, setSourceForm] = useState<LeadSourceFormValues>({
    clientName: "",
    name: "",
    kind: "website_form",
  });
  const [sourceFormErrors, setSourceFormErrors] = useState<
    Readonly<Partial<Record<keyof LeadSourceFormValues, string>>>
  >({});
  const [creatingSource, setCreatingSource] = useState(false);
  const [revokingSourceId, setRevokingSourceId] = useState<string | null>(null);
  const [sourceMessage, setSourceMessage] = useState<string | null>(null);
  const [revealedKey, setRevealedKey] = useState<{
    readonly sourceName: string;
    readonly apiKey: string;
  } | null>(null);
  const [queuedAlerts, setQueuedAlerts] = useState<readonly QueuedAlert[] | null>(null);
  const [sweeping, setSweeping] = useState(false);
  const [sweepMessage, setSweepMessage] = useState<string | null>(null);
  const [sweepSchedule, setSweepSchedule] = useState<SweepSchedule | null>(null);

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

  const loadClients = useCallback(async () => {
    try {
      const response = await fetch("/api/clients", {
        headers: { accept: "application/json" },
        cache: "no-store",
      });
      const body: unknown = await response.json().catch(() => null);
      const loaded = response.status === 200 ? parseClientsBody(body) : null;
      if (loaded !== null) {
        setClients(loaded);
      }
    } catch {
      // The panel keeps its last honest state; adding a client reports errors.
    }
  }, []);

  const createClient = useCallback(async () => {
    const checked = validateClientForm(clientForm);
    if (!checked.ok) {
      setClientFormErrors(checked.errors);
      return;
    }
    setClientFormErrors({});
    setCreatingClient(true);
    setClientMessage(null);
    try {
      const response = await fetch("/api/clients", {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        cache: "no-store",
        body: JSON.stringify(checked.payload),
      });
      const body: unknown = await response.json().catch(() => null);
      const created = response.status === 201 ? parseCreatedClient(body) : null;
      if (created === null) {
        setClientMessage(clientErrorMessage(response.status, parseApiErrorCode(body)));
        return;
      }
      setClients((current) => applyCreatedClient(current ?? [], created));
      setClientForm({ name: "", defaultOwner: "", escalationTarget: "", slaMinutes: "5" });
      setClientMessage(
        `${created.name} added. New leads for this client default to ${created.defaultOwner}, escalating to ${created.escalationTarget} after ${created.slaMinutes} minutes.`,
      );
    } catch {
      setClientMessage(clientErrorMessage(0, null));
    } finally {
      setCreatingClient(false);
    }
  }, [clientForm]);

  const loadLeadSources = useCallback(async () => {
    try {
      const response = await fetch("/api/lead-sources", {
        headers: { accept: "application/json" },
        cache: "no-store",
      });
      const body: unknown = await response.json().catch(() => null);
      const loaded = response.status === 200 ? parseLeadSourcesBody(body) : null;
      if (loaded !== null) {
        setSources(loaded);
      }
    } catch {
      // The panel keeps its last honest state; creating a source reports errors.
    }
  }, []);

  const createLeadSource = useCallback(async () => {
    const checked = validateLeadSourceForm(sourceForm);
    if (!checked.ok) {
      setSourceFormErrors(checked.errors);
      return;
    }
    setSourceFormErrors({});
    setCreatingSource(true);
    setSourceMessage(null);
    try {
      const response = await fetch("/api/lead-sources", {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        cache: "no-store",
        body: JSON.stringify(checked.payload),
      });
      const body: unknown = await response.json().catch(() => null);
      const created = response.status === 201 ? parseCreatedLeadSource(body) : null;
      if (created === null) {
        setSourceMessage(leadSourceErrorMessage(response.status, parseApiErrorCode(body)));
        return;
      }
      setSources((current) => applyLeadSource(current ?? [], created.source));
      setSourceForm({ clientName: "", name: "", kind: "website_form" });
      // The full key exists only in this response and this panel state.
      // Hiding it or leaving the page loses it; only a hash is stored.
      setRevealedKey({ sourceName: created.source.name, apiKey: created.apiKey });
      setSourceMessage(
        `${created.source.name} created for ${created.source.clientName}. Copy the key now, it is shown once.`,
      );
    } catch {
      setSourceMessage(leadSourceErrorMessage(0, null));
    } finally {
      setCreatingSource(false);
    }
  }, [sourceForm]);

  const revokeLeadSource = useCallback(async (source: LeadSource) => {
    setRevokingSourceId(source.id);
    setSourceMessage(null);
    try {
      const response = await fetch(`/api/lead-sources/${encodeURIComponent(source.id)}`, {
        method: "DELETE",
        headers: { accept: "application/json" },
        cache: "no-store",
      });
      const body: unknown = await response.json().catch(() => null);
      const revoked = response.status === 200 ? parseRevokedLeadSource(body) : null;
      if (revoked === null) {
        setSourceMessage(leadSourceErrorMessage(response.status, parseApiErrorCode(body)));
        return;
      }
      setSources((current) => applyLeadSource(current ?? [], revoked));
      setRevealedKey((current) =>
        current !== null && current.sourceName === revoked.name ? null : current,
      );
      setSourceMessage(`${revoked.name} key revoked. That form can no longer send leads.`);
    } catch {
      setSourceMessage(leadSourceErrorMessage(0, null));
    } finally {
      setRevokingSourceId(null);
    }
  }, []);

  const copyRevealedKey = useCallback(async () => {
    if (revealedKey === null) return;
    try {
      await navigator.clipboard.writeText(revealedKey.apiKey);
      setSourceMessage("Key copied. Store it in the form or CRM that will send leads.");
    } catch {
      setSourceMessage("Copy was blocked by the browser. Select the key text and copy it manually.");
    }
  }, [revealedKey]);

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

  const loadSweepSchedule = useCallback(async () => {
    try {
      const response = await fetch("/api/jobs/sweep-schedule", {
        headers: { accept: "application/json" },
        cache: "no-store",
      });
      const body: unknown = await response.json().catch(() => null);
      const schedule = response.status === 200 ? parseSweepSchedule(body) : null;
      if (schedule !== null) {
        setSweepSchedule(schedule);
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
          void loadClients();
          void loadLeadSources();
          void loadSweepSchedule();
        }
      }
    }
    void checkLeads();
    return () => {
      cancelled = true;
    };
  }, [fetchLeads, loadClients, loadLeadSources, loadQueuedAlerts, loadSweepSchedule]);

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
          <div className="sweep-panel" aria-labelledby="clients-heading">
            <h3 id="clients-heading">Client locations</h3>
            <p className="workspace-copy">
              The local businesses your agency generates leads for, with the default owner,
              escalation target and response target for each. Picking a saved client in the
              manual lead form fills those defaults in.
            </p>
            {clients !== null && clients.length === 0 ? (
              <p className="workspace-copy" style={{ marginTop: 16 }}>
                No client locations saved yet. Add your first client below.
              </p>
            ) : null}
            {clients !== null && clients.length > 0 ? (
              <div className="workspace-grid" style={{ marginTop: 16 }}>
                {clients.map((client) => {
                  const clientLeads = state.leads.filter((lead) => lead.clientId === client.id);
                  const waiting = clientLeads.filter(
                    (lead) => lead.status === "awaiting_response",
                  ).length;
                  return (
                    <article className="workspace-item" key={client.id}>
                      <h3>{client.name}</h3>
                      <p>
                        Owner {client.defaultOwner} · escalates to {client.escalationTarget}
                      </p>
                      <p>
                        Response target {client.slaMinutes} minutes · {clientLeads.length}{" "}
                        {clientLeads.length === 1 ? "lead" : "leads"}, {waiting} waiting
                      </p>
                    </article>
                  );
                })}
              </div>
            ) : null}
            <form
              className="manual-lead-form"
              aria-labelledby="add-client-heading"
              onSubmit={(event) => {
                event.preventDefault();
                void createClient();
              }}
            >
              <h3 id="add-client-heading">Add a client location</h3>
              <div className="manual-lead-grid">
                {(
                  [
                    ["name", "Client name", "Bright Dental"],
                    ["defaultOwner", "Default owner", "Sara Khan"],
                    ["escalationTarget", "Escalation target", "Practice Manager"],
                    ["slaMinutes", "Response target, minutes", "5"],
                  ] as const
                ).map(([field, label, placeholder]) => (
                  <div className="login-field" key={field}>
                    <label htmlFor={`client-${field}`}>{label}</label>
                    <input
                      id={`client-${field}`}
                      name={field}
                      type={field === "slaMinutes" ? "number" : "text"}
                      min={field === "slaMinutes" ? 1 : undefined}
                      max={field === "slaMinutes" ? 1440 : undefined}
                      autoComplete="off"
                      placeholder={placeholder}
                      value={clientForm[field]}
                      aria-invalid={clientFormErrors[field] ? true : undefined}
                      aria-describedby={
                        clientFormErrors[field] ? `client-${field}-error` : undefined
                      }
                      onChange={(event) =>
                        setClientForm((current) => ({ ...current, [field]: event.target.value }))
                      }
                    />
                    {clientFormErrors[field] ? (
                      <p className="login-field-error" id={`client-${field}-error`}>
                        {clientFormErrors[field]}
                      </p>
                    ) : null}
                  </div>
                ))}
              </div>
              <button type="submit" className="manual-lead-submit" disabled={creatingClient}>
                {creatingClient ? "Adding client" : "Add client location"}
              </button>
            </form>
            {clientMessage ? (
              <p className="workspace-copy" style={{ marginTop: 16 }} role="status">
                {clientMessage}
              </p>
            ) : null}
          </div>
        ) : null}

        {state.kind === "ready" ? (
          <div className="sweep-panel" aria-labelledby="lead-sources-heading">
            <h3 id="lead-sources-heading">Lead sources</h3>
            <p className="workspace-copy">
              One webhook key per client form or channel. Send leads to POST
              /api/webhooks/leads with the key in the x-api-key header and only the lead name
              and enquiry in the payload. Agency, client, owner, escalation target and
              response target come from the source on the server, never from the payload.
              Only an agency admin can create or revoke a key, and the full key is shown once
              because only its hash is stored.
            </p>
            {sources !== null && sources.length === 0 ? (
              <p className="workspace-copy" style={{ marginTop: 16 }}>
                No lead sources yet. Save a client location above, then add its first source
                below.
              </p>
            ) : null}
            {sources !== null && sources.length > 0 ? (
              <div className="workspace-grid" style={{ marginTop: 16 }}>
                {sources.map((source) => (
                  <article className="workspace-item" key={source.id}>
                    <h3>{source.name}</h3>
                    <p>
                      {source.clientName} · {leadSourceKindLabel(source.kind)} · key starts{" "}
                      {source.keyPrefix}
                    </p>
                    <p>
                      Owner {source.defaultOwner} · escalates to {source.escalationTarget} ·
                      response target {source.slaMinutes} minutes
                    </p>
                    <p>
                      <span
                        className="status-pill"
                        data-tone={source.revokedAt !== null ? "breached" : "booked"}
                      >
                        {leadSourceStatusLabel(source)}
                      </span>{" "}
                      {source.lastUsedAt !== null
                        ? `Last lead ${new Date(source.lastUsedAt).toLocaleString([], {
                            day: "numeric",
                            month: "short",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}`
                        : "No lead received through this key yet"}
                    </p>
                    {source.revokedAt === null ? (
                      <div className="lead-actions">
                        <button
                          type="button"
                          className="text-action"
                          disabled={revokingSourceId === source.id}
                          aria-label={`Revoke key for ${source.name}`}
                          onClick={() => void revokeLeadSource(source)}
                        >
                          {revokingSourceId === source.id ? "Revoking" : "Revoke key"}
                        </button>
                      </div>
                    ) : null}
                  </article>
                ))}
              </div>
            ) : null}
            {revealedKey !== null ? (
              <div className="source-key-box" role="status">
                <h3>Key for {revealedKey.sourceName}, shown once</h3>
                <p className="workspace-copy">
                  Copy it into the form or CRM now. It cannot be shown again. If it is lost,
                  revoke this source and create a new one.
                </p>
                <code className="source-key-value">{revealedKey.apiKey}</code>
                <div className="lead-actions">
                  <button type="button" className="text-action" onClick={() => void copyRevealedKey()}>
                    Copy key
                  </button>
                  <button
                    type="button"
                    className="text-action"
                    onClick={() => setRevealedKey(null)}
                  >
                    I stored it, hide key
                  </button>
                </div>
              </div>
            ) : null}
            <form
              className="manual-lead-form"
              aria-labelledby="add-lead-source-heading"
              onSubmit={(event) => {
                event.preventDefault();
                void createLeadSource();
              }}
            >
              <h3 id="add-lead-source-heading">Add a lead source</h3>
              <div className="manual-lead-grid">
                <div className="login-field">
                  <label htmlFor="source-clientName">Saved client name</label>
                  <input
                    id="source-clientName"
                    name="clientName"
                    type="text"
                    autoComplete="off"
                    placeholder="Bright Dental"
                    value={sourceForm.clientName}
                    list="saved-clients"
                    aria-invalid={sourceFormErrors.clientName ? true : undefined}
                    aria-describedby={
                      sourceFormErrors.clientName ? "source-clientName-error" : undefined
                    }
                    onChange={(event) =>
                      setSourceForm((current) => ({ ...current, clientName: event.target.value }))
                    }
                  />
                  {sourceFormErrors.clientName ? (
                    <p className="login-field-error" id="source-clientName-error">
                      {sourceFormErrors.clientName}
                    </p>
                  ) : null}
                </div>
                <div className="login-field">
                  <label htmlFor="source-name">Source name</label>
                  <input
                    id="source-name"
                    name="name"
                    type="text"
                    autoComplete="off"
                    placeholder="Website contact form"
                    value={sourceForm.name}
                    aria-invalid={sourceFormErrors.name ? true : undefined}
                    aria-describedby={sourceFormErrors.name ? "source-name-error" : undefined}
                    onChange={(event) =>
                      setSourceForm((current) => ({ ...current, name: event.target.value }))
                    }
                  />
                  {sourceFormErrors.name ? (
                    <p className="login-field-error" id="source-name-error">
                      {sourceFormErrors.name}
                    </p>
                  ) : null}
                </div>
                <div className="login-field">
                  <label htmlFor="source-kind">Source type</label>
                  <select
                    id="source-kind"
                    name="kind"
                    value={sourceForm.kind}
                    aria-invalid={sourceFormErrors.kind ? true : undefined}
                    aria-describedby={sourceFormErrors.kind ? "source-kind-error" : undefined}
                    onChange={(event) =>
                      setSourceForm((current) => ({ ...current, kind: event.target.value }))
                    }
                  >
                    {LEAD_SOURCE_KINDS.map((kind) => (
                      <option key={kind} value={kind}>
                        {leadSourceKindLabel(kind)}
                      </option>
                    ))}
                  </select>
                  {sourceFormErrors.kind ? (
                    <p className="login-field-error" id="source-kind-error">
                      {sourceFormErrors.kind}
                    </p>
                  ) : null}
                </div>
              </div>
              <button type="submit" className="manual-lead-submit" disabled={creatingSource}>
                {creatingSource ? "Creating source" : "Create source and show key once"}
              </button>
            </form>
            {sourceMessage ? (
              <p className="workspace-copy" style={{ marginTop: 16 }} role="status">
                {sourceMessage}
              </p>
            ) : null}
          </div>
        ) : null}
        {state.kind === "ready" ? <RulesPanel /> : null}
        {state.kind === "ready" ? <TemplatesPanel /> : null}
        {state.kind === "ready" ? <TeamPanel /> : null}
        {state.kind === "ready" ? <AuditPanel /> : null}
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
                    list={field === "clientName" ? "saved-clients" : undefined}
                    aria-invalid={formErrors[field] ? true : undefined}
                    aria-describedby={formErrors[field] ? `manual-${field}-error` : undefined}
                    onChange={(event) => {
                      const value = event.target.value;
                      setForm((current) => {
                        const next = { ...current, [field]: value };
                        if (field === "clientName" && clients !== null) {
                          const saved = clients.find(
                            (client) => client.name.toLowerCase() === value.trim().toLowerCase(),
                          );
                          if (saved) {
                            next.owner = saved.defaultOwner;
                            next.escalationTarget = saved.escalationTarget;
                            next.slaMinutes = String(saved.slaMinutes);
                          }
                        }
                        return next;
                      });
                    }}
                  />
                  {formErrors[field] ? (
                    <p className="login-field-error" id={`manual-${field}-error`}>
                      {formErrors[field]}
                    </p>
                  ) : null}
                </div>
              ))}
            </div>
            <datalist id="saved-clients">
              {(clients ?? []).map((client) => (
                <option key={client.id} value={client.name} />
              ))}
            </datalist>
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
            {sweepSchedule !== null ? (
              <p className="workspace-copy" style={{ marginTop: 12 }} role="status">
                {sweepScheduleMessage(sweepSchedule)}
              </p>
            ) : null}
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
                  {lead.recoveryRuleName ? (
                    <span className="status-pill">Rule: {lead.recoveryRuleName}</span>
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
