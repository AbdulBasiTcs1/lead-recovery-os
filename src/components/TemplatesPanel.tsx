"use client";

import { useCallback, useEffect, useState } from "react";
import { parseApiErrorCode } from "../domain/login-form";
import {
  applyCreatedTemplate,
  parseTemplateBody,
  parseTemplatesBody,
  placeholdersIn,
  removeTemplate,
  templateChannelLabel,
  templateErrorMessage,
  templatePreview,
  validateTemplateForm,
  TEMPLATE_CHANNELS,
  type AgencyTemplate,
  type TemplateFormValues,
} from "../domain/templates";

/**
 * Agency message templates from GET /api/templates. Only approved fact
 * placeholders are allowed, and every template needs human approval of
 * the exact rendered text before sending. Only an agency admin can add
 * or delete one; operators can read them.
 */
export function TemplatesPanel() {
  const [templates, setTemplates] = useState<readonly AgencyTemplate[] | null>(null);
  const [form, setForm] = useState<TemplateFormValues>({
    name: "",
    channel: "sms_email",
    body: "Hi {{lead_name}}, thanks for contacting {{client_name}}. We are on it and will confirm the next step shortly.",
  });
  const [formErrors, setFormErrors] = useState<
    Readonly<Partial<Record<keyof TemplateFormValues, string>>>
  >({});
  const [creating, setCreating] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function loadTemplates() {
      try {
        const response = await fetch("/api/templates", {
          headers: { accept: "application/json" },
          cache: "no-store",
        });
        const body: unknown = await response.json().catch(() => null);
        const loaded = response.status === 200 ? parseTemplatesBody(body) : null;
        if (!cancelled && loaded !== null) setTemplates(loaded);
      } catch {
        // The panel keeps its last honest state; saving reports errors.
      }
    }
    void loadTemplates();
    return () => {
      cancelled = true;
    };
  }, []);

  const createTemplate = useCallback(async () => {
    const checked = validateTemplateForm(form);
    if (!checked.ok) {
      setFormErrors(checked.errors);
      return;
    }
    setFormErrors({});
    setCreating(true);
    setMessage(null);
    try {
      const response = await fetch("/api/templates", {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        cache: "no-store",
        body: JSON.stringify(checked.payload),
      });
      const body: unknown = await response.json().catch(() => null);
      const created = response.status === 201 ? parseTemplateBody(body) : null;
      if (created === null) {
        setMessage(templateErrorMessage(response.status, parseApiErrorCode(body)));
        return;
      }
      setTemplates((current) => applyCreatedTemplate(current ?? [], created));
      setForm({ name: "", channel: "sms_email", body: "" });
      setMessage(
        `${created.name} saved. A human must approve the exact rendered text before it is sent.`,
      );
    } catch {
      setMessage(templateErrorMessage(0, null));
    } finally {
      setCreating(false);
    }
  }, [form]);

  const deleteTemplate = useCallback(async (template: AgencyTemplate) => {
    setDeletingId(template.id);
    setMessage(null);
    try {
      const response = await fetch(`/api/templates/${encodeURIComponent(template.id)}`, {
        method: "DELETE",
        headers: { accept: "application/json" },
        cache: "no-store",
      });
      const body: unknown = await response.json().catch(() => null);
      const deleted = response.status === 200 ? parseTemplateBody(body) : null;
      if (deleted === null) {
        setMessage(templateErrorMessage(response.status, parseApiErrorCode(body)));
        return;
      }
      setTemplates((current) => removeTemplate(current ?? [], deleted.id));
      setMessage(`${deleted.name} deleted.`);
    } catch {
      setMessage(templateErrorMessage(0, null));
    } finally {
      setDeletingId(null);
    }
  }, []);

  const preview = templatePreview(form.body);

  return (
    <div className="sweep-panel" aria-labelledby="templates-heading">
      <h3 id="templates-heading">Message templates</h3>
      <p className="workspace-copy">
        Wording your agency approves once, rendered only from approved facts:{" "}
        {"{{lead_name}}, {{client_name}}, {{option_one}}, {{option_two}} and {{callback_window}}"}.
        Unknown facts are rejected, so a template cannot invent a price or a time. Every
        rendered message still needs human approval of the exact text before sending. Only an
        agency admin can add or delete a template.
      </p>
      {templates !== null && templates.length === 0 ? (
        <p className="workspace-copy" style={{ marginTop: 16 }}>
          No templates saved yet. Add your first approved template below.
        </p>
      ) : null}
      {templates !== null && templates.length > 0 ? (
        <div className="workspace-grid" style={{ marginTop: 16 }}>
          {templates.map((template) => (
            <article className="workspace-item" key={template.id}>
              <h3>{template.name}</h3>
              <p>
                {templateChannelLabel(template.channel)} · facts{" "}
                {[...new Set(placeholdersIn(template.body))]
                  .map((name) => `{{${name}}}`)
                  .join(", ")}
              </p>
              <p>{template.body}</p>
              <p>
                <span className="status-pill" data-tone="at_risk">
                  Human approval required
                </span>
              </p>
              <div className="lead-actions">
                <button
                  type="button"
                  className="text-action"
                  disabled={deletingId === template.id}
                  aria-label={`Delete template ${template.name}`}
                  onClick={() => void deleteTemplate(template)}
                >
                  {deletingId === template.id ? "Deleting" : "Delete template"}
                </button>
              </div>
            </article>
          ))}
        </div>
      ) : null}
      <form
        className="manual-lead-form"
        aria-labelledby="add-template-heading"
        onSubmit={(event) => {
          event.preventDefault();
          void createTemplate();
        }}
      >
        <h3 id="add-template-heading">Add a template</h3>
        <div className="manual-lead-grid">
          <div className="login-field">
            <label htmlFor="template-name">Template name</label>
            <input
              id="template-name"
              name="name"
              type="text"
              autoComplete="off"
              placeholder="Fast acknowledgement"
              value={form.name}
              aria-invalid={formErrors.name ? true : undefined}
              aria-describedby={formErrors.name ? "template-name-error" : undefined}
              onChange={(event) =>
                setForm((current) => ({ ...current, name: event.target.value }))
              }
            />
            {formErrors.name ? (
              <p className="login-field-error" id="template-name-error">
                {formErrors.name}
              </p>
            ) : null}
          </div>
          <div className="login-field">
            <label htmlFor="template-channel">Channel</label>
            <select
              id="template-channel"
              name="channel"
              value={form.channel}
              aria-invalid={formErrors.channel ? true : undefined}
              aria-describedby={formErrors.channel ? "template-channel-error" : undefined}
              onChange={(event) =>
                setForm((current) => ({ ...current, channel: event.target.value }))
              }
            >
              {TEMPLATE_CHANNELS.map((channel) => (
                <option key={channel} value={channel}>
                  {templateChannelLabel(channel)}
                </option>
              ))}
            </select>
            {formErrors.channel ? (
              <p className="login-field-error" id="template-channel-error">
                {formErrors.channel}
              </p>
            ) : null}
          </div>
          <div className="login-field template-body-field">
            <label htmlFor="template-body">Message text</label>
            <textarea
              id="template-body"
              name="body"
              rows={4}
              autoComplete="off"
              placeholder="Hi {{lead_name}}, thanks for contacting {{client_name}}."
              value={form.body}
              aria-invalid={formErrors.body ? true : undefined}
              aria-describedby={formErrors.body ? "template-body-error" : undefined}
              onChange={(event) =>
                setForm((current) => ({ ...current, body: event.target.value }))
              }
            />
            {formErrors.body ? (
              <p className="login-field-error" id="template-body-error">
                {formErrors.body}
              </p>
            ) : null}
          </div>
        </div>
        {preview !== null ? (
          <p className="workspace-copy" style={{ marginTop: 4 }}>
            Sample preview, not a real message: {preview}
          </p>
        ) : null}
        <button
          type="submit"
          className="manual-lead-submit"
          style={{ marginTop: 18 }}
          disabled={creating}
        >
          {creating ? "Saving template" : "Save template"}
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
