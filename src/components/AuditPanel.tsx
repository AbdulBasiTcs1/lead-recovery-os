"use client";

import { useCallback, useEffect, useState } from "react";
import {
  auditActionLabel,
  auditErrorMessage,
  parseAuditEventsBody,
  type AgencyAuditEvent,
} from "../domain/audit-log";

/**
 * Live audit log from GET /api/audit. Events are recorded on the
 * server for signed in actions, webhook lead intake and sweep alerts
 * and escalations in this agency only. They are stored in memory and
 * reset on server restart, and the copy says so honestly.
 */
export function AuditPanel() {
  const [events, setEvents] = useState<readonly AgencyAuditEvent[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const fetchEvents = useCallback(async (): Promise<
    { readonly events: readonly AgencyAuditEvent[] } | { readonly message: string }
  > => {
    try {
      const response = await fetch("/api/audit?limit=50", {
        headers: { accept: "application/json" },
        cache: "no-store",
      });
      const body: unknown = await response.json().catch(() => null);
      const loaded = response.status === 200 ? parseAuditEventsBody(body) : null;
      if (loaded === null) return { message: auditErrorMessage(response.status) };
      return { events: loaded };
    } catch {
      return { message: auditErrorMessage(0) };
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function loadEvents() {
      const result = await fetchEvents();
      if (cancelled) return;
      if ("events" in result) {
        setEvents(result.events);
        setMessage(null);
      } else {
        setMessage(result.message);
      }
    }
    void loadEvents();
    return () => {
      cancelled = true;
    };
  }, [fetchEvents]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    const result = await fetchEvents();
    if ("events" in result) {
      setEvents(result.events);
      setMessage(null);
    } else {
      setMessage(result.message);
    }
    setRefreshing(false);
  }, [fetchEvents]);

  return (
    <div className="sweep-panel" aria-labelledby="audit-heading">
      <h3 id="audit-heading">Audit log</h3>
      <p className="workspace-copy">
        Who did what in your agency workspace: leads added by hand or by webhook, status
        changes, owner alerts queued and escalations from the timer check, and client, lead
        source, template and recovery rule changes. Newest first. Events are stored in memory
        on this server and reset when it restarts, so this is a live record for the current
        run, not a permanent archive yet. Key material is never recorded.
      </p>
      <button
        type="button"
        className="manual-lead-submit"
        disabled={refreshing}
        onClick={() => void refresh()}
      >
        {refreshing ? "Refreshing audit log" : "Refresh audit log"}
      </button>
      {events !== null && events.length === 0 ? (
        <p className="workspace-copy" style={{ marginTop: 16 }}>
          No audit events yet. Add a client or a lead, or change a lead status, and the action
          will appear here.
        </p>
      ) : null}
      {events !== null && events.length > 0 ? (
        <ul className="audit-events">
          {events.map((event) => (
            <li key={event.id}>
              <div>
                <strong>{auditActionLabel(event.action)}</strong>
                <span>
                  {event.subjectLabel}. {event.detail}
                </span>
                <span>By {event.actorLabel}</span>
              </div>
              <time dateTime={new Date(event.createdAt).toISOString()}>
                {new Date(event.createdAt).toLocaleString([], {
                  day: "numeric",
                  month: "short",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </time>
            </li>
          ))}
        </ul>
      ) : null}
      {message ? (
        <p className="workspace-copy" style={{ marginTop: 16 }} role="status">
          {message}
        </p>
      ) : null}
    </div>
  );
}
