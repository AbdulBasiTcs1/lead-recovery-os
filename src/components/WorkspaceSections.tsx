"use client";

import { useMemo, useState } from "react";
import { formatDuration } from "../domain/recovery";
import type { Lead } from "../domain/types";
import {
  DEMO_RULES,
  DEMO_TEAM,
  DEMO_TEMPLATES,
  roleCan,
  summarizeClients,
} from "../domain/workspace";

type WorkspaceTab = "clients" | "rules" | "templates" | "proof" | "integrations" | "team";

const TABS: readonly { id: WorkspaceTab; label: string }[] = [
  { id: "clients", label: "Clients" },
  { id: "rules", label: "Recovery Rules" },
  { id: "templates", label: "Templates" },
  { id: "proof", label: "Proof Report" },
  { id: "integrations", label: "Integrations" },
  { id: "team", label: "Team" },
];

function roleLabel(role: string): string {
  if (role === "agency_admin") return "Agency Admin";
  if (role === "operator") return "Operator";
  return "Client Viewer";
}

export function WorkspaceSections({ leads, now }: { leads: readonly Lead[]; now: number }) {
  const [tab, setTab] = useState<WorkspaceTab>("clients");
  const clients = useMemo(() => summarizeClients(leads, now), [leads, now]);

  return (
    <section className="workspace-card" id="workspace" aria-labelledby="workspace-heading">
      <div className="workspace-head">
        <div>
          <p className="section-kicker">Agency Workspace</p>
          <h2 id="workspace-heading">Clients, rules and proof.</h2>
          <p className="workspace-copy">
            Demo workspace data only. Every number below is computed live from the sample leads above.
          </p>
        </div>
        <span className="live-label">Demo data</span>
      </div>

      <div className="workspace-tabs" role="tablist" aria-label="Workspace sections">
        {TABS.map((item) => (
          <button
            type="button"
            role="tab"
            key={item.id}
            aria-selected={tab === item.id}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === "clients" ? (
        <div className="workspace-grid" role="tabpanel" aria-label="Client locations">
          {clients.map((client) => (
            <article className="workspace-item" key={client.clientName}>
              <h3>{client.clientName}</h3>
              <p>{client.owners.join(", ")}</p>
              <dl className="workspace-facts">
                <div><dt>Waiting</dt><dd>{client.waiting}</dd></div>
                <div><dt>At risk</dt><dd>{client.atRisk}</dd></div>
                <div><dt>Breached</dt><dd>{client.breached}</dd></div>
                <div><dt>Booked</dt><dd>{client.booked}</dd></div>
              </dl>
            </article>
          ))}
        </div>
      ) : null}

      {tab === "rules" ? (
        <div className="workspace-grid" role="tabpanel" aria-label="Recovery rules">
          {DEMO_RULES.map((rule) => (
            <article className="workspace-item" key={rule.id}>
              <h3>{rule.name}</h3>
              <p>Reply within {rule.slaMinutes} minutes. Alert owner {rule.alertBeforeMinutes} minutes before the deadline.</p>
              <p><strong>Escalates to:</strong> {rule.escalationTarget}</p>
              <p><strong>Stops when:</strong> {rule.stopConditions.join(", ").toLowerCase()}.</p>
            </article>
          ))}
        </div>
      ) : null}

      {tab === "templates" ? (
        <div className="workspace-grid" role="tabpanel" aria-label="Message templates">
          {DEMO_TEMPLATES.map((template) => (
            <article className="workspace-item" key={template.id}>
              <h3>{template.name}</h3>
              <p className="workspace-channel">{template.channel} · Human approval required</p>
              <p className="template-body">{template.body}</p>
            </article>
          ))}
        </div>
      ) : null}

      {tab === "proof" ? (
        <div className="proof-table-wrap" role="tabpanel" aria-label="Weekly proof report">
          <table className="proof-table">
            <caption>Demo proof report by client. Sample data, not customer results.</caption>
            <thead>
              <tr>
                <th scope="col">Client</th>
                <th scope="col">Leads</th>
                <th scope="col">Recovered</th>
                <th scope="col">Booked</th>
                <th scope="col">Breached now</th>
                <th scope="col">Median response</th>
              </tr>
            </thead>
            <tbody>
              {clients.map((client) => (
                <tr key={client.clientName}>
                  <th scope="row">{client.clientName}</th>
                  <td>{client.total}</td>
                  <td>{client.recovered}</td>
                  <td>{client.booked}</td>
                  <td>{client.breached}</td>
                  <td>{client.medianResponseSeconds === null ? "No data" : formatDuration(client.medianResponseSeconds)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {tab === "integrations" ? (
        <div className="workspace-grid" role="tabpanel" aria-label="Integrations and webhook setup">
          <article className="workspace-item">
            <h3>Lead webhook</h3>
            <p>Send new leads to the intake endpoint with an idempotency key so retries never duplicate a lead.</p>
            <p className="template-body">POST /api/webhooks/leads</p>
            <p>Validated payload, optional API key, 64 KB body limit and rate limiting are active.</p>
          </article>
          <article className="workspace-item">
            <h3>Email notifications</h3>
            <p>Provider boundary is next. No email leaves this demo.</p>
            <p><strong>Status:</strong> Not connected</p>
          </article>
          <article className="workspace-item">
            <h3>AI draft assistant</h3>
            <p>Drafts will use approved client facts only, with human approval before sending.</p>
            <p><strong>Status:</strong> Not connected</p>
          </article>
        </div>
      ) : null}

      {tab === "team" ? (
        <div className="workspace-grid" role="tabpanel" aria-label="Team and roles">
          {DEMO_TEAM.map((member) => (
            <article className="workspace-item" key={member.name}>
              <h3>{member.name}</h3>
              <p>{roleLabel(member.role)}</p>
              <p>{member.scope}</p>
              <p>
                {roleCan(member.role, "rules:write")
                  ? "Can edit rules and templates."
                  : roleCan(member.role, "leads:write")
                    ? "Can work leads. Cannot edit rules."
                    : "Read only proof access."}
              </p>
            </article>
          ))}
        </div>
      ) : null}
    </section>
  );
}
