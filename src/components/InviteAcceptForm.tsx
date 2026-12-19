"use client";

import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import type { FormEvent } from "react";
import { parseApiErrorCode, roleLabel } from "../domain/login-form";
import { MIN_SIGNUP_PASSWORD_LENGTH } from "../domain/signup-form";
import { acceptInviteErrorMessage, inviteTokenFromHash } from "../domain/team";

interface JoinedState {
  readonly email: string;
  readonly agencyName: string;
  readonly role: string;
}

function subscribeToHash(): () => void {
  return () => {};
}

/** "checking" on the server, then the fragment token or "" on the client. */
function tokenSnapshot(): string {
  return inviteTokenFromHash(window.location.hash) ?? "";
}

function serverTokenSnapshot(): string {
  return "checking";
}

function parseJoined(body: unknown): { email: string; agencyName: string; role: string } | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  if (record.ok !== true) return null;
  const user = record.user;
  if (typeof user !== "object" || user === null || Array.isArray(user)) return null;
  const fields = user as Record<string, unknown>;
  if (
    typeof fields.email !== "string" ||
    typeof fields.agencyName !== "string" ||
    typeof fields.role !== "string"
  ) {
    return null;
  }
  return { email: fields.email, agencyName: fields.agencyName, role: fields.role };
}

/**
 * Accept a one time team invite. The token arrives in the link
 * fragment, so it never reaches server logs, and is posted once with
 * the chosen password.
 */
export function InviteAcceptForm() {
  const token = useSyncExternalStore(subscribeToHash, tokenSnapshot, serverTokenSnapshot);
  const [joined, setJoined] = useState<JoinedState | null>(null);
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || token === "checking" || token === "") return;
    if (password.length < MIN_SIGNUP_PASSWORD_LENGTH) {
      setFormError(`Use at least ${MIN_SIGNUP_PASSWORD_LENGTH} characters. A short phrase works well.`);
      return;
    }
    if (password !== confirmPassword) {
      setFormError("Passwords do not match. Type the same password twice.");
      return;
    }
    setFormError(null);
    setSubmitting(true);
    try {
      const response = await fetch("/api/auth/accept-invite", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        cache: "no-store",
        body: JSON.stringify({ token, password }),
      });
      const body: unknown = await response.json().catch(() => null);
      const parsedJoined = response.status === 201 ? parseJoined(body) : null;
      if (parsedJoined === null) {
        setFormError(acceptInviteErrorMessage(response.status, parseApiErrorCode(body)));
        return;
      }
      // Clear the token from the address bar now it has been used.
      window.history.replaceState(null, "", window.location.pathname);
      setJoined(parsedJoined);
    } catch {
      setFormError(acceptInviteErrorMessage(0, null));
    } finally {
      setSubmitting(false);
    }
  }

  if (joined === null && token === "checking") {
    return (
      <div className="login-card">
        <p className="workspace-copy" role="status">
          Checking your invite link.
        </p>
      </div>
    );
  }

  if (joined === null && token === "") {
    return (
      <div className="login-card">
        <h2 className="login-card-title">This invite link is incomplete</h2>
        <p className="workspace-copy">
          Open the full one time link your agency admin shared with you. If it still fails, ask
          them for a new invite.
        </p>
        <p className="workspace-copy" style={{ marginTop: 16 }}>
          Already have an account? <Link href="/login">Sign in</Link>
        </p>
      </div>
    );
  }

  if (joined !== null) {
    return (
      <div className="login-card">
        <h2 className="login-card-title">Welcome to {joined.agencyName}</h2>
        <p className="workspace-copy">
          You joined as {roleLabel(joined.role)} with {joined.email}. You are signed in now.
        </p>
        <p className="workspace-copy" style={{ marginTop: 16 }}>
          <Link href="/">Open your agency workspace</Link>
        </p>
      </div>
    );
  }

  return (
    <form className="login-card" onSubmit={(event) => void handleSubmit(event)}>
      <h2 className="login-card-title">Join your agency workspace</h2>
      <p className="workspace-copy">
        Choose a password for your account. This invite link works once and then stops working.
      </p>
      <div className="login-field" style={{ marginTop: 16 }}>
        <label htmlFor="invite-password">Password</label>
        <input
          id="invite-password"
          name="password"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
      </div>
      <div className="login-field" style={{ marginTop: 12 }}>
        <label htmlFor="invite-confirm-password">Confirm password</label>
        <input
          id="invite-confirm-password"
          name="confirmPassword"
          type="password"
          autoComplete="new-password"
          value={confirmPassword}
          onChange={(event) => setConfirmPassword(event.target.value)}
        />
      </div>
      {formError ? (
        <p className="login-error" role="alert" style={{ marginTop: 12 }}>
          {formError}
        </p>
      ) : null}
      <button type="submit" className="login-submit" style={{ marginTop: 18 }} disabled={submitting}>
        {submitting ? "Joining workspace" : "Join workspace"}
      </button>
    </form>
  );
}
