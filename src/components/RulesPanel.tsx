"use client";

import { useCallback, useEffect, useState } from "react";
import { parseApiErrorCode } from "../domain/login-form";
import {
  applyCreatedRule,
  parseRecoveryRuleBody,
  parseRecoveryRulesBody,
  quietHoursLabel,
  recoveryRuleErrorMessage,
  removeRule,
  validateRecoveryRuleForm,
  type AgencyRecoveryRule,
  type RecoveryRuleFormValues,
} from "../domain/recovery-rules";

const EMPTY_FORM: RecoveryRuleFormValues = {
  name: "",
  slaMinutes: "5",
  alertBeforeMinutes: "3",
  escalationTarget: "",
  maxRecoveryAttempts: "3",
  quietHoursStart: "",
  quietHoursEnd: "",
  isDefault: false,
};

/**
 * Agency recovery rules from GET /api/rules. Only an agency admin can
 * add or delete one; operators can read them. One rule can be the
 * default: new manual and webhook leads snapshot its target, alert
 * window, escalation target and attempt cap at intake.
 */
export function RulesPanel() {
  const [rules, setRules] = useState<readonly AgencyRecoveryRule[] | null>(null);
  const [form, setForm] = useState<RecoveryRuleFormValues>(EMPTY_FORM);
  const [formErrors, setFormErrors] = useState<
    Readonly<Partial<Record<keyof RecoveryRuleFormValues, string>>>
  >({});
  const [creating, setCreating] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function loadRules() {
      try {
        const response = await fetch("/api/rules", {
          headers: { accept: "application/json" },
          cache: "no-store",
        });
        const body: unknown = await response.json().catch(() => null);
        const loaded = response.status === 200 ? parseRecoveryRulesBody(body) : null;
        if (!cancelled && loaded !== null) setRules(loaded);
      } catch {
        // The panel keeps its last honest state; saving reports errors.
      }
    }
    void loadRules();
    return () => {
      cancelled = true;
    };
  }, []);

  const createRule = useCallback(async () => {
    const checked = validateRecoveryRuleForm(form);
    if (!checked.ok) {
      setFormErrors(checked.errors);
      return;
    }
    setFormErrors({});
    setCreating(true);
    setMessage(null);
    try {
      const response = await fetch("/api/rules", {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        cache: "no-store",
        body: JSON.stringify(checked.payload),
      });
      const body: unknown = await response.json().catch(() => null);
      const created = response.status === 201 ? parseRecoveryRuleBody(body) : null;
      if (created === null) {
        setMessage(recoveryRuleErrorMessage(response.status, parseApiErrorCode(body)));
        return;
      }
      setRules((current) => applyCreatedRule(current ?? [], created));
      setForm(EMPTY_FORM);
      setMessage(
        created.isDefault
          ? `${created.name} saved as the default rule. New leads will use it at intake.`
          : `${created.name} saved for your agency.`,
      );
    } catch {
      setMessage(recoveryRuleErrorMessage(0, null));
    } finally {
      setCreating(false);
    }
  }, [form]);

  const deleteRule = useCallback(async (rule: AgencyRecoveryRule) => {
    setDeletingId(rule.id);
    setMessage(null);
    try {
      const response = await fetch(`/api/rules/${encodeURIComponent(rule.id)}`, {
        method: "DELETE",
        headers: { accept: "application/json" },
        cache: "no-store",
      });
      const body: unknown = await response.json().catch(() => null);
      const deleted = response.status === 200 ? parseRecoveryRuleBody(body) : null;
      if (deleted === null) {
        setMessage(recoveryRuleErrorMessage(response.status, parseApiErrorCode(body)));
        return;
      }
      setRules((current) => removeRule(current ?? [], deleted.id));
      setMessage(`${deleted.name} deleted.`);
    } catch {
      setMessage(recoveryRuleErrorMessage(0, null));
    } finally {
      setDeletingId(null);
    }
  }, []);

  const fields = [
    ["name", "Rule name", "Standard 5 minute response", "text"],
    ["slaMinutes", "Response target, minutes", "5", "number"],
    ["alertBeforeMinutes", "Alert before deadline, minutes", "3", "number"],
    ["escalationTarget", "Escalation target", "Practice Manager", "text"],
    ["maxRecoveryAttempts", "Maximum recovery attempts", "3", "number"],
    ["quietHoursStart", "Quiet hours start, optional", "21:00", "time"],
    ["quietHoursEnd", "Quiet hours end, optional", "08:00", "time"],
  ] as const;

  return (
    <div className="sweep-panel" aria-labelledby="rules-heading">
      <h3 id="rules-heading">Recovery rules</h3>
      <p className="workspace-copy">
        The response standard your agency works to: how fast a lead must be answered, when to
        alert before the deadline, who receives the escalation, how many recovery attempts are
        allowed, and optional quiet hours. Only an agency admin can add or delete a rule. Mark
        one rule as the default and every new manual or webhook lead will snapshot its target,
        alert window and escalation target at intake. Leads already in the queue keep the
        standard they arrived under.
      </p>
      {rules !== null && rules.length === 0 ? (
        <p className="workspace-copy" style={{ marginTop: 16 }}>
          No recovery rules saved yet. Add your first rule below.
        </p>
      ) : null}
      {rules !== null && rules.length > 0 ? (
        <div className="workspace-grid" style={{ marginTop: 16 }}>
          {rules.map((rule) => (
            <article className="workspace-item" key={rule.id}>
              <h3>{rule.name}</h3>
              {rule.isDefault ? (
                <p>
                  <span className="status-pill" data-tone="booked">
                    Default for new leads
                  </span>
                </p>
              ) : null}
              <p>
                Respond within {rule.slaMinutes} minutes ·{" "}
                {rule.alertBeforeMinutes > 0
                  ? `alert ${rule.alertBeforeMinutes} minutes before the deadline`
                  : "no early alert"}
              </p>
              <p>
                Escalates to {rule.escalationTarget} · up to {rule.maxRecoveryAttempts} recovery{" "}
                {rule.maxRecoveryAttempts === 1 ? "attempt" : "attempts"} · {quietHoursLabel(rule)}
              </p>
              <div className="lead-actions">
                <button
                  type="button"
                  className="text-action"
                  disabled={deletingId === rule.id}
                  aria-label={`Delete recovery rule ${rule.name}`}
                  onClick={() => void deleteRule(rule)}
                >
                  {deletingId === rule.id ? "Deleting" : "Delete rule"}
                </button>
              </div>
            </article>
          ))}
        </div>
      ) : null}
      <form
        className="manual-lead-form"
        aria-labelledby="add-rule-heading"
        onSubmit={(event) => {
          event.preventDefault();
          void createRule();
        }}
      >
        <h3 id="add-rule-heading">Add a recovery rule</h3>
        <div className="manual-lead-grid">
          {fields.map(([field, label, placeholder, type]) => (
            <div className="login-field" key={field}>
              <label htmlFor={`rule-${field}`}>{label}</label>
              <input
                id={`rule-${field}`}
                name={field}
                type={type}
                autoComplete="off"
                placeholder={placeholder}
                value={form[field]}
                aria-invalid={formErrors[field] ? true : undefined}
                aria-describedby={formErrors[field] ? `rule-${field}-error` : undefined}
                onChange={(event) =>
                  setForm((current) => ({ ...current, [field]: event.target.value }))
                }
              />
              {formErrors[field] ? (
                <p className="login-field-error" id={`rule-${field}-error`}>
                  {formErrors[field]}
                </p>
              ) : null}
            </div>
          ))}
        </div>
        <label className="rule-default-toggle" htmlFor="rule-isDefault">
          <input
            id="rule-isDefault"
            name="isDefault"
            type="checkbox"
            checked={form.isDefault}
            onChange={(event) =>
              setForm((current) => ({ ...current, isDefault: event.target.checked }))
            }
          />
          <span>
            Use as the default rule for new leads. It replaces any current default and applies
            at intake to manual and webhook leads.
          </span>
        </label>
        <button
          type="submit"
          className="manual-lead-submit"
          style={{ marginTop: 18 }}
          disabled={creating}
        >
          {creating ? "Saving rule" : "Save rule"}
        </button>
      </form>
      {message ? (
        <p className="workspace-copy" style={{ marginTop: 16 }} role="status">
          {message}
        </p>
      ) : null}
    </div>
  );
}
