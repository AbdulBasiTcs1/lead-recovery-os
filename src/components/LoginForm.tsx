"use client";

import Link from "next/link";

import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import {
  hasLoginFormErrors,
  loginErrorMessage,
  parseApiErrorCode,
  parseSessionIdentity,
  roleLabel,
  validateLoginForm,
} from "../domain/login-form";
import type { LoginFormErrors, SessionIdentity } from "../domain/login-form";
import {
  hasSignupFormErrors,
  signupErrorMessage,
  validateSignupForm,
} from "../domain/signup-form";
import type { SignupFormErrors } from "../domain/signup-form";

type ViewState =
  | { readonly kind: "checking" }
  | { readonly kind: "signed_out" }
  | { readonly kind: "signed_in"; readonly identity: SessionIdentity };

export function LoginForm() {
  const [view, setView] = useState<ViewState>({ kind: "checking" });
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<LoginFormErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [mode, setMode] = useState<"sign_in" | "create">("sign_in");
  const [agencyName, setAgencyName] = useState("");
  const [signupErrors, setSignupErrors] = useState<SignupFormErrors>({});

  useEffect(() => {
    let cancelled = false;
    async function checkSession() {
      try {
        const response = await fetch("/api/auth/me", {
          headers: { Accept: "application/json" },
          cache: "no-store",
        });
        const body: unknown = await response.json().catch(() => null);
        const identity = response.ok ? parseSessionIdentity(body) : null;
        if (!cancelled) {
          setView(identity ? { kind: "signed_in", identity } : { kind: "signed_out" });
        }
      } catch {
        if (!cancelled) {
          setView({ kind: "signed_out" });
        }
      }
    }
    void checkSession();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    if (mode === "create") {
      const errors = validateSignupForm(agencyName, email, password);
      setSignupErrors(errors);
      setFormError(null);
      if (hasSignupFormErrors(errors)) return;
      setSubmitting(true);
      try {
        const response = await fetch("/api/auth/signup", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          cache: "no-store",
          body: JSON.stringify({ agencyName: agencyName.trim(), email: email.trim(), password }),
        });
        const body: unknown = await response.json().catch(() => null);
        const identity = response.ok ? parseSessionIdentity(body) : null;
        if (identity) {
          setPassword("");
          setView({ kind: "signed_in", identity });
          return;
        }
        const retryAfter = Number(response.headers.get("Retry-After"));
        setFormError(
          signupErrorMessage(
            response.status,
            parseApiErrorCode(body),
            Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
          ),
        );
      } catch {
        setFormError(signupErrorMessage(0, null, null));
      } finally {
        setSubmitting(false);
      }
      return;
    }
    const errors = validateLoginForm(email, password);
    setFieldErrors(errors);
    setFormError(null);
    if (hasLoginFormErrors(errors)) return;

    setSubmitting(true);
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        cache: "no-store",
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const body: unknown = await response.json().catch(() => null);
      const identity = response.ok ? parseSessionIdentity(body) : null;
      if (identity) {
        setPassword("");
        setView({ kind: "signed_in", identity });
        return;
      }
      const retryAfter = Number(response.headers.get("Retry-After"));
      setFormError(
        loginErrorMessage(
          response.status,
          parseApiErrorCode(body),
          Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
        ),
      );
    } catch {
      setFormError(loginErrorMessage(0, null, null));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSignOut() {
    if (signingOut) return;
    setSigningOut(true);
    setFormError(null);
    try {
      await fetch("/api/auth/logout", { method: "POST", cache: "no-store" });
      setView({ kind: "signed_out" });
    } catch {
      setFormError("Sign out did not complete. Check your connection and try again.");
    } finally {
      setSigningOut(false);
    }
  }

  if (view.kind === "checking") {
    return (
      <div className="login-card" aria-live="polite">
        <p className="login-status">Checking your session.</p>
      </div>
    );
  }

  if (view.kind === "signed_in") {
    const { identity } = view;
    return (
      <div className="login-card">
        <p className="section-kicker">Signed in</p>
        <h2 className="login-card-title">{identity.email ?? identity.id}</h2>
        <dl className="login-facts">
          <div>
            <dt>Role</dt>
            <dd>{roleLabel(identity.role)}</dd>
          </div>
          <div>
            <dt>Agency</dt>
            <dd>{identity.agencyId}</dd>
          </div>
        </dl>
        {formError ? (
          <p className="login-error" role="alert">
            {formError}
          </p>
        ) : null}
        <Link className="login-submit login-submit-link" href="/">
          Open command center
        </Link>
        <button type="button" className="login-secondary" onClick={handleSignOut} disabled={signingOut}>
          {signingOut ? "Signing out." : "Sign out"}
        </button>
        <p className="login-note">
          The command center still shows clearly labelled demo data. Persisted agency leads connect in a later slice.
        </p>
      </div>
    );
  }

  return (
    <form className="login-card" onSubmit={handleSubmit} noValidate>
      {mode === "create" ? (
        <div className="login-field">
          <label htmlFor="signup-agency">Agency name</label>
          <input
            id="signup-agency"
            name="agencyName"
            type="text"
            autoComplete="organization"
            value={agencyName}
            onChange={(event) => setAgencyName(event.target.value)}
            aria-invalid={signupErrors.agencyName !== undefined}
            aria-describedby={signupErrors.agencyName ? "signup-agency-error" : undefined}
            placeholder="Bright Growth Agency"
          />
          {signupErrors.agencyName ? (
            <p className="login-field-error" id="signup-agency-error">
              {signupErrors.agencyName}
            </p>
          ) : null}
        </div>
      ) : null}
      <div className="login-field">
        <label htmlFor="login-email">Email</label>
        <input
          id="login-email"
          name="email"
          type="email"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          aria-invalid={(mode === "create" ? signupErrors.email : fieldErrors.email) !== undefined}
          aria-describedby={
            (mode === "create" ? signupErrors.email : fieldErrors.email)
              ? "login-email-error"
              : undefined
          }
          placeholder="you@agency.example"
        />
        {(mode === "create" ? signupErrors.email : fieldErrors.email) ? (
          <p className="login-field-error" id="login-email-error">
            {mode === "create" ? signupErrors.email : fieldErrors.email}
          </p>
        ) : null}
      </div>

      <div className="login-field">
        <label htmlFor="login-password">Password</label>
        <input
          id="login-password"
          name="password"
          type="password"
          autoComplete={mode === "create" ? "new-password" : "current-password"}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          aria-invalid={
            (mode === "create" ? signupErrors.password : fieldErrors.password) !== undefined
          }
          aria-describedby={
            (mode === "create" ? signupErrors.password : fieldErrors.password)
              ? "login-password-error"
              : undefined
          }
          placeholder={mode === "create" ? "At least 12 characters" : "Your password"}
        />
        {(mode === "create" ? signupErrors.password : fieldErrors.password) ? (
          <p className="login-field-error" id="login-password-error">
            {mode === "create" ? signupErrors.password : fieldErrors.password}
          </p>
        ) : null}
      </div>

      {formError ? (
        <p className="login-error" role="alert">
          {formError}
        </p>
      ) : null}

      <button type="submit" className="login-submit" disabled={submitting}>
        {mode === "create"
          ? submitting
            ? "Creating your workspace."
            : "Create workspace"
          : submitting
            ? "Signing in."
            : "Sign in"}
      </button>
      <button
        type="button"
        className="login-secondary"
        onClick={() => {
          setMode(mode === "create" ? "sign_in" : "create");
          setFormError(null);
          setFieldErrors({});
          setSignupErrors({});
        }}
      >
        {mode === "create" ? "Already have an account? Sign in" : "New here? Create a workspace"}
      </button>

      <p className="login-note">
        {mode === "create"
          ? "Creating a workspace makes you its agency admin. There is no email verification or password reset yet, and workspace data on this deployment resets when the server restarts."
          : "Operator configured accounts and created workspaces both sign in here. The demo workspace stays open without an account."}
      </p>
      <Link className="login-demo-link" href="/">
        Open the demo workspace <span aria-hidden="true">→</span>
      </Link>
    </form>
  );
}
