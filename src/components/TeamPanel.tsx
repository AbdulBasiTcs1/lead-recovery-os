"use client";

import { useCallback, useEffect, useState } from "react";
import { parseClientsBody, type ClientLocation } from "../domain/clients";
import { parseApiErrorCode, roleLabel } from "../domain/login-form";
import {
  inviteLink,
  parseCreatedInviteBody,
  parseInviteBody,
  parseMemberBody,
  parseTeamBody,
  teamErrorMessage,
  validateInviteForm,
  type TeamInviteView,
  type TeamMemberView,
  type TeamView,
} from "../domain/team";
import type { TeamRole } from "../domain/workspace";

async function fetchTeam(): Promise<{
  team: TeamView | null;
  clients: readonly ClientLocation[] | null;
}> {
  try {
    const [teamResponse, clientsResponse] = await Promise.all([
      fetch("/api/team", { headers: { accept: "application/json" }, cache: "no-store" }),
      fetch("/api/clients", { headers: { accept: "application/json" }, cache: "no-store" }),
    ]);
    const teamBody: unknown = await teamResponse.json().catch(() => null);
    const clientsBody: unknown = await clientsResponse.json().catch(() => null);
    return {
      team: teamResponse.status === 200 ? parseTeamBody(teamBody) : null,
      clients: clientsResponse.status === 200 ? parseClientsBody(clientsBody) : null,
    };
  } catch {
    return { team: null, clients: null };
  }
}

interface RoleDraft {
  readonly role: TeamRole;
  readonly clientIds: readonly string[];
}

/**
 * Agency team from GET /api/team. Admins invite members with a one
 * time link (no email provider is connected yet, so the admin shares
 * the link), change roles and remove members. Operators can read the
 * list. Removing a member or changing their role ends their existing
 * sessions at once.
 */
export function TeamPanel() {
  const [team, setTeam] = useState<TeamView | null>(null);
  const [clients, setClients] = useState<readonly ClientLocation[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [email, setEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<TeamRole>("operator");
  const [inviteClientIds, setInviteClientIds] = useState<readonly string[]>([]);
  const [formErrors, setFormErrors] = useState<
    Readonly<Partial<Record<"email" | "clientIds", string>>>
  >({});
  const [creating, setCreating] = useState(false);
  const [createdLink, setCreatedLink] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Readonly<Record<string, RoleDraft>>>({});
  const [message, setMessage] = useState<string | null>(null);

  const loadTeam = useCallback(async () => {
    const loaded = await fetchTeam();
    if (loaded.team !== null) {
      setTeam(loaded.team);
      setLoadFailed(false);
    } else {
      setLoadFailed(true);
    }
    if (loaded.clients !== null) setClients(loaded.clients);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      const loaded = await fetchTeam();
      if (cancelled) return;
      if (loaded.team !== null) {
        setTeam(loaded.team);
        setLoadFailed(false);
      } else {
        setLoadFailed(true);
      }
      if (loaded.clients !== null) setClients(loaded.clients);
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  const clientName = useCallback(
    (clientId: string) => clients.find((client) => client.id === clientId)?.name ?? clientId,
    [clients],
  );

  const createInvite = useCallback(async () => {
    const checked = validateInviteForm({ email, role: inviteRole, clientIds: inviteClientIds });
    if (!checked.ok) {
      setFormErrors(checked.errors);
      return;
    }
    setFormErrors({});
    setCreating(true);
    setMessage(null);
    setCreatedLink(null);
    try {
      const response = await fetch("/api/team", {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        cache: "no-store",
        body: JSON.stringify(checked.payload),
      });
      const body: unknown = await response.json().catch(() => null);
      const created = response.status === 201 ? parseCreatedInviteBody(body) : null;
      if (created === null) {
        setMessage(teamErrorMessage(response.status, parseApiErrorCode(body)));
        return;
      }
      setCreatedLink(inviteLink(window.location.origin, created.inviteToken));
      setEmail("");
      setInviteClientIds([]);
      setMessage(
        `Invite created for ${created.invite.email}. Share the one time link below yourself: no email is sent. It expires in 7 days.`,
      );
      await loadTeam();
    } catch {
      setMessage(teamErrorMessage(0, null));
    } finally {
      setCreating(false);
    }
  }, [email, inviteRole, inviteClientIds, loadTeam]);

  const revokeInvite = useCallback(
    async (invite: TeamInviteView) => {
      setBusyId(invite.id);
      setMessage(null);
      try {
        const response = await fetch(`/api/team/invites/${encodeURIComponent(invite.id)}`, {
          method: "DELETE",
          headers: { accept: "application/json" },
          cache: "no-store",
        });
        const body: unknown = await response.json().catch(() => null);
        const revoked = response.status === 200 ? parseInviteBody(body) : null;
        if (revoked === null) {
          setMessage(teamErrorMessage(response.status, parseApiErrorCode(body)));
          return;
        }
        setMessage(`Invite for ${revoked.email} revoked. Its link no longer works.`);
        await loadTeam();
      } catch {
        setMessage(teamErrorMessage(0, null));
      } finally {
        setBusyId(null);
      }
    },
    [loadTeam],
  );

  const saveRole = useCallback(
    async (member: TeamMemberView) => {
      const draft = drafts[member.id] ?? { role: member.role, clientIds: member.clientIds };
      if (draft.role === "client_viewer" && draft.clientIds.length === 0) {
        setMessage("Choose at least one client location this viewer may see.");
        return;
      }
      setBusyId(member.id);
      setMessage(null);
      try {
        const response = await fetch(`/api/team/members/${encodeURIComponent(member.id)}`, {
          method: "PATCH",
          headers: { accept: "application/json", "content-type": "application/json" },
          cache: "no-store",
          body: JSON.stringify({
            role: draft.role,
            clientIds: draft.role === "client_viewer" ? draft.clientIds : [],
          }),
        });
        const body: unknown = await response.json().catch(() => null);
        const updated = response.status === 200 ? parseMemberBody(body) : null;
        if (updated === null) {
          setMessage(teamErrorMessage(response.status, parseApiErrorCode(body)));
          return;
        }
        setMessage(
          `${updated.email} is now ${roleLabel(updated.role)}. Their existing sessions have ended, so they sign in again under the new role.`,
        );
        await loadTeam();
      } catch {
        setMessage(teamErrorMessage(0, null));
      } finally {
        setBusyId(null);
      }
    },
    [drafts, loadTeam],
  );

  const removeMember = useCallback(
    async (member: TeamMemberView) => {
      setBusyId(member.id);
      setMessage(null);
      try {
        const response = await fetch(`/api/team/members/${encodeURIComponent(member.id)}`, {
          method: "DELETE",
          headers: { accept: "application/json" },
          cache: "no-store",
        });
        const body: unknown = await response.json().catch(() => null);
        const removed = response.status === 200 ? parseMemberBody(body) : null;
        if (removed === null) {
          setMessage(teamErrorMessage(response.status, parseApiErrorCode(body)));
          return;
        }
        setMessage(`${removed.email} removed. Their sessions have ended.`);
        await loadTeam();
      } catch {
        setMessage(teamErrorMessage(0, null));
      } finally {
        setBusyId(null);
      }
    },
    [loadTeam],
  );

  const toggleClient = (
    current: readonly string[],
    clientId: string,
    apply: (next: readonly string[]) => void,
  ) => {
    apply(
      current.includes(clientId)
        ? current.filter((id) => id !== clientId)
        : [...current, clientId],
    );
  };

  const clientCheckboxes = (
    selected: readonly string[],
    apply: (next: readonly string[]) => void,
    idPrefix: string,
  ) =>
    clients.length === 0 ? (
      <p className="workspace-copy">
        Save a client location first, then a client viewer can be scoped to it.
      </p>
    ) : (
      <div>
        {clients.map((client) => (
          <label className="rule-default-toggle" htmlFor={`${idPrefix}-${client.id}`} key={client.id}>
            <input
              id={`${idPrefix}-${client.id}`}
              type="checkbox"
              checked={selected.includes(client.id)}
              onChange={() => toggleClient(selected, client.id, apply)}
            />
            <span>{client.name}</span>
          </label>
        ))}
      </div>
    );

  return (
    <div className="sweep-panel" aria-labelledby="team-heading">
      <h3 id="team-heading">Team</h3>
      <p className="workspace-copy">
        Who can sign in to this agency workspace and what they can do. Agency admins manage
        everything, operators work leads, and client viewers see only their client locations.
        No email provider is connected yet, so invites are one time links an admin shares
        directly. They expire in 7 days and work once.
      </p>
      {loadFailed && team === null ? (
        <p className="workspace-copy" style={{ marginTop: 16 }} role="status">
          The team list could not be loaded. Refresh the page, then retry.
        </p>
      ) : null}
      {team !== null ? (
        <div className="workspace-grid" style={{ marginTop: 16 }}>
          {team.members.map((member) => {
            const draft = drafts[member.id] ?? { role: member.role, clientIds: member.clientIds };
            const manageable =
              team.canManage && member.source === "registered" && member.id !== team.currentUserId;
            return (
              <article className="workspace-item" key={member.id}>
                <h3>{member.email}</h3>
                <p>
                  <span className="status-pill" data-tone={member.role === "agency_admin" ? "booked" : "replied"}>
                    {roleLabel(member.role)}
                  </span>{" "}
                  {member.id === team.currentUserId ? <span className="status-pill">You</span> : null}
                </p>
                <p>
                  {member.role === "client_viewer"
                    ? `Sees ${member.clientIds.map(clientName).join(", ")}`
                    : "Sees all client locations"}
                  {member.source === "operator_configured"
                    ? " · configured by the operator, read only here"
                    : member.createdAt !== null
                      ? ` · joined ${new Date(member.createdAt).toLocaleDateString("en-GB")}`
                      : ""}
                </p>
                {manageable ? (
                  <div>
                    <div className="login-field">
                      <label htmlFor={`team-role-${member.id}`}>Role for {member.email}</label>
                      <select
                        id={`team-role-${member.id}`}
                        value={draft.role}
                        onChange={(event) =>
                          setDrafts((current) => ({
                            ...current,
                            [member.id]: {
                              role: event.target.value as TeamRole,
                              clientIds: draft.clientIds,
                            },
                          }))
                        }
                      >
                        <option value="agency_admin">Agency admin</option>
                        <option value="operator">Operator</option>
                        <option value="client_viewer">Client viewer</option>
                      </select>
                    </div>
                    {draft.role === "client_viewer"
                      ? clientCheckboxes(
                          draft.clientIds,
                          (next) =>
                            setDrafts((current) => ({
                              ...current,
                              [member.id]: { role: draft.role, clientIds: next },
                            })),
                          `team-member-client-${member.id}`,
                        )
                      : null}
                    <div className="lead-actions">
                      <button
                        type="button"
                        className="text-action"
                        disabled={busyId === member.id}
                        aria-label={`Save role for ${member.email}`}
                        onClick={() => void saveRole(member)}
                      >
                        {busyId === member.id ? "Saving" : "Save role"}
                      </button>
                      <button
                        type="button"
                        className="text-action"
                        disabled={busyId === member.id}
                        aria-label={`Remove ${member.email} from the team`}
                        onClick={() => void removeMember(member)}
                      >
                        Remove member
                      </button>
                    </div>
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      ) : null}
      {team !== null && team.invites.length > 0 ? (
        <div style={{ marginTop: 16 }}>
          <h3>Pending invites</h3>
          <div className="workspace-grid" style={{ marginTop: 12 }}>
            {team.invites.map((invite) => (
              <article className="workspace-item" key={invite.id}>
                <h3>{invite.email}</h3>
                <p>
                  <span className="status-pill">{roleLabel(invite.role)}</span>
                </p>
                <p>
                  {invite.role === "client_viewer"
                    ? `Will see ${invite.clientIds.map(clientName).join(", ")} · `
                    : ""}
                  Expires {new Date(invite.expiresAt).toLocaleDateString("en-GB")}
                </p>
                {team.canManage ? (
                  <div className="lead-actions">
                    <button
                      type="button"
                      className="text-action"
                      disabled={busyId === invite.id}
                      aria-label={`Revoke invite for ${invite.email}`}
                      onClick={() => void revokeInvite(invite)}
                    >
                      {busyId === invite.id ? "Revoking" : "Revoke invite"}
                    </button>
                  </div>
                ) : null}
              </article>
            ))}
          </div>
        </div>
      ) : null}
      {team !== null && team.canManage ? (
        <form
          className="manual-lead-form"
          aria-labelledby="invite-heading"
          onSubmit={(event) => {
            event.preventDefault();
            void createInvite();
          }}
        >
          <h3 id="invite-heading">Invite a team member</h3>
          <div className="manual-lead-grid">
            <div className="login-field">
              <label htmlFor="invite-email">Email address</label>
              <input
                id="invite-email"
                name="email"
                type="email"
                autoComplete="off"
                placeholder="teammate@agency.example"
                value={email}
                aria-invalid={formErrors.email ? true : undefined}
                aria-describedby={formErrors.email ? "invite-email-error" : undefined}
                onChange={(event) => setEmail(event.target.value)}
              />
              {formErrors.email ? (
                <p className="login-field-error" id="invite-email-error">
                  {formErrors.email}
                </p>
              ) : null}
            </div>
            <div className="login-field">
              <label htmlFor="invite-role">Role</label>
              <select
                id="invite-role"
                name="role"
                value={inviteRole}
                onChange={(event) => setInviteRole(event.target.value as TeamRole)}
              >
                <option value="agency_admin">Agency admin</option>
                <option value="operator">Operator</option>
                <option value="client_viewer">Client viewer</option>
              </select>
            </div>
          </div>
          {inviteRole === "client_viewer" ? (
            <div style={{ marginTop: 12 }}>
              <p className="workspace-copy">Client locations this viewer may see:</p>
              {clientCheckboxes(inviteClientIds, setInviteClientIds, "invite-client")}
              {formErrors.clientIds ? (
                <p className="login-field-error">{formErrors.clientIds}</p>
              ) : null}
            </div>
          ) : null}
          <button type="submit" className="manual-lead-submit" style={{ marginTop: 18 }} disabled={creating}>
            {creating ? "Creating invite" : "Create one time invite link"}
          </button>
        </form>
      ) : null}
      {createdLink !== null ? (
        <div style={{ marginTop: 16 }}>
          <p className="workspace-copy">
            One time invite link, shown once. Share it with the invited person through a channel
            you trust. Anyone with this link can join with that email, so treat it like a password.
          </p>
          <p className="workspace-copy" style={{ overflowWrap: "anywhere", userSelect: "all" }}>
            {createdLink}
          </p>
          <div className="lead-actions">
            <button
              type="button"
              className="text-action"
              onClick={() => {
                void navigator.clipboard
                  ?.writeText(createdLink)
                  .then(() => setMessage("Invite link copied."))
                  .catch(() => setMessage("Copy failed. Select the link text and copy it manually."));
              }}
            >
              Copy invite link
            </button>
            <button type="button" className="text-action" onClick={() => setCreatedLink(null)}>
              Hide link
            </button>
          </div>
        </div>
      ) : null}
      {message ? (
        <p className="workspace-copy" style={{ marginTop: 16 }} role="status">
          {message}
        </p>
      ) : null}
    </div>
  );
}
