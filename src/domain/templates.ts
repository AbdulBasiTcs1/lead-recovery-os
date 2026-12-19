import { renderTemplate } from "./drafting";

/**
 * Agency message templates. A template may only use approved fact
 * placeholders, so a draft can never invent a price, time or promise
 * the agency did not supply. Every template requires human approval of
 * the exact rendered text before sending; that is fixed on the server
 * and cannot be switched off from the payload.
 */
export const TEMPLATE_CHANNELS = ["sms", "email", "sms_email"] as const;
export type TemplateChannel = (typeof TEMPLATE_CHANNELS)[number];

export const APPROVED_PLACEHOLDERS = [
  "lead_name",
  "client_name",
  "option_one",
  "option_two",
  "callback_window",
] as const;
export type ApprovedPlaceholder = (typeof APPROVED_PLACEHOLDERS)[number];

export interface AgencyTemplate {
  readonly id: string;
  readonly agencyId: string;
  readonly name: string;
  readonly channel: TemplateChannel;
  readonly body: string;
  readonly requiresApproval: true;
  readonly createdAt: number;
}

export function templateChannelLabel(channel: TemplateChannel): string {
  if (channel === "sms") return "SMS";
  if (channel === "email") return "Email";
  return "SMS + Email";
}

export function placeholdersIn(body: string): string[] {
  return [...body.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/g)].map((match) => match[1] ?? "");
}

/**
 * Returns a plain error message, or null when the body is safe to save.
 * Unknown placeholders, unbalanced braces and missing lead or client
 * personalisation all fail closed.
 */
export function templateBodyError(body: string): string | null {
  const trimmed = body.trim();
  if (trimmed.length < 10) return "Write at least 10 characters of message text.";
  if (trimmed.length > 1000) return "Keep the message to 1000 characters or fewer.";
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    return "The message must be one paragraph with no control characters.";
  }
  const placeholders = placeholdersIn(trimmed);
  const withoutPlaceholders = trimmed.replace(/\{\{\s*[a-z_]+\s*\}\}/g, "");
  if (withoutPlaceholders.includes("{{") || withoutPlaceholders.includes("}}")) {
    return "Fix the placeholder braces. Use the form {{lead_name}}.";
  }
  const unknown = placeholders.filter(
    (placeholder) => !(APPROVED_PLACEHOLDERS as readonly string[]).includes(placeholder),
  );
  if (unknown.length > 0) {
    return `Only approved facts are allowed: ${APPROVED_PLACEHOLDERS.map((name) => `{{${name}}}`).join(", ")}. Remove {{${unknown[0]}}}.`;
  }
  if (!placeholders.includes("lead_name") || !placeholders.includes("client_name")) {
    return "Include {{lead_name}} and {{client_name}} so every message is personalised.";
  }
  return null;
}

/** Preview with clearly sample facts. Never presented as a real message. */
export function templatePreview(body: string): string | null {
  if (templateBodyError(body) !== null) return null;
  try {
    return renderTemplate(
      { id: "preview", name: "Preview", channel: "SMS", body: body.trim(), requiresApproval: true },
      {
        lead_name: "Emma W.",
        client_name: "Bright Dental",
        option_one: "Tuesday at 10:00",
        option_two: "Wednesday at 14:00",
        callback_window: "today between 4 and 5",
      },
    );
  } catch {
    return null;
  }
}

export interface TemplateFormValues {
  readonly name: string;
  readonly channel: string;
  readonly body: string;
}

export type TemplateFormResult =
  | {
      readonly ok: true;
      readonly payload: {
        readonly name: string;
        readonly channel: TemplateChannel;
        readonly body: string;
      };
    }
  | { readonly ok: false; readonly errors: Readonly<Partial<Record<keyof TemplateFormValues, string>>> };

export function validateTemplateForm(values: TemplateFormValues): TemplateFormResult {
  const errors: Partial<Record<keyof TemplateFormValues, string>> = {};
  const name = values.name.trim();
  if (name.length === 0) errors.name = "Give the template a name.";
  else if (name.length > 120) errors.name = "Keep the name to 120 characters or fewer.";
  const channel = (TEMPLATE_CHANNELS as readonly string[]).includes(values.channel)
    ? (values.channel as TemplateChannel)
    : null;
  if (channel === null) errors.channel = "Choose SMS, Email, or SMS + Email.";
  const bodyError = templateBodyError(values.body);
  if (bodyError !== null) errors.body = bodyError;
  if (Object.keys(errors).length > 0 || channel === null) return { ok: false, errors };
  return { ok: true, payload: { name, channel, body: values.body.trim() } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseTemplate(value: unknown): AgencyTemplate | null {
  if (!isRecord(value)) return null;
  const { id, agencyId, name, channel, body, requiresApproval, createdAt } = value;
  if (
    typeof id !== "string" || id.length === 0 || id.length > 200 ||
    typeof agencyId !== "string" || agencyId.length === 0 || agencyId.length > 200 ||
    typeof name !== "string" || name.length === 0 || name.length > 120 ||
    typeof channel !== "string" ||
    !(TEMPLATE_CHANNELS as readonly string[]).includes(channel) ||
    typeof body !== "string" || templateBodyError(body) !== null ||
    requiresApproval !== true ||
    typeof createdAt !== "number" || !Number.isFinite(createdAt) || createdAt <= 0
  ) {
    return null;
  }
  return {
    id,
    agencyId,
    name,
    channel: channel as TemplateChannel,
    body,
    requiresApproval: true,
    createdAt,
  };
}

/** Fail closed: one malformed template rejects the whole payload. */
export function parseTemplatesBody(body: unknown): AgencyTemplate[] | null {
  if (!isRecord(body) || body.ok !== true || !Array.isArray(body.templates)) return null;
  if (body.templates.length > 500) return null;
  const templates: AgencyTemplate[] = [];
  for (const entry of body.templates) {
    const template = parseTemplate(entry);
    if (template === null) return null;
    templates.push(template);
  }
  return templates.sort((a, b) => a.name.localeCompare(b.name));
}

export function parseTemplateBody(body: unknown): AgencyTemplate | null {
  if (!isRecord(body) || body.ok !== true) return null;
  return parseTemplate(body.template);
}

export function applyCreatedTemplate(
  templates: readonly AgencyTemplate[],
  created: AgencyTemplate,
): AgencyTemplate[] {
  return [...templates.filter((template) => template.id !== created.id), created].sort((a, b) =>
    a.name.localeCompare(b.name),
  );
}

export function removeTemplate(
  templates: readonly AgencyTemplate[],
  removedId: string,
): AgencyTemplate[] {
  return templates.filter((template) => template.id !== removedId);
}

export function templateErrorMessage(status: number, code: string | null): string {
  if (status === 401) return "Your session has ended. Sign in again, then retry.";
  if (status === 403) {
    return "Only an agency admin can add or delete templates. Ask an agency admin.";
  }
  if (status === 404) return "That template no longer exists for your agency.";
  if (status === 409 || code === "template_exists") {
    return "A template with that name already exists for your agency.";
  }
  if (status === 429) return "Too many template changes. Wait a moment, then retry.";
  if (status === 503) return "Sign in is not configured on this deployment yet.";
  if (status === 400) {
    return "Template failed validation. Use only approved facts such as {{lead_name}} and {{client_name}}.";
  }
  return "Templates could not be saved. Check your connection, then retry.";
}
