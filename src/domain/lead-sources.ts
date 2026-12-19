/**
 * Lead sources for the signed in agency. A lead source binds one client
 * location to one intake channel and one webhook API key. The key is
 * shown once at creation and only its hash is kept on the server, so
 * this public shape carries a short key prefix for identification and
 * never the key itself. Routing fields are a snapshot of the client
 * defaults taken at creation: revoke and recreate the source to change
 * them, so a live integration never changes behaviour silently.
 */
export const LEAD_SOURCE_KINDS = [
  "website_form",
  "missed_call",
  "instagram_dm",
  "google_ads",
  "crm_webhook",
] as const;

export type LeadSourceKind = (typeof LEAD_SOURCE_KINDS)[number];

const KIND_LABELS: Readonly<Record<LeadSourceKind, string>> = {
  website_form: "Website form",
  missed_call: "Missed call",
  instagram_dm: "Instagram DM",
  google_ads: "Google Ads",
  crm_webhook: "CRM webhook",
};

export function leadSourceKindLabel(kind: LeadSourceKind): string {
  return KIND_LABELS[kind];
}

export function isLeadSourceKind(value: unknown): value is LeadSourceKind {
  return typeof value === "string" && (LEAD_SOURCE_KINDS as readonly string[]).includes(value);
}

export interface LeadSource {
  readonly id: string;
  readonly agencyId: string;
  readonly clientId: string;
  readonly clientName: string;
  readonly name: string;
  readonly kind: LeadSourceKind;
  /** First characters of the API key, safe to show. Never the full key. */
  readonly keyPrefix: string;
  readonly defaultOwner: string;
  readonly escalationTarget: string;
  readonly slaMinutes: number;
  readonly createdAt: number;
  readonly lastUsedAt: number | null;
  readonly revokedAt: number | null;
}

export interface LeadSourceFormValues {
  readonly clientName: string;
  readonly name: string;
  readonly kind: string;
}

export type LeadSourceFormResult =
  | {
      readonly ok: true;
      readonly payload: {
        readonly clientName: string;
        readonly name: string;
        readonly kind: LeadSourceKind;
      };
    }
  | { readonly ok: false; readonly errors: Readonly<Partial<Record<keyof LeadSourceFormValues, string>>> };

export function validateLeadSourceForm(values: LeadSourceFormValues): LeadSourceFormResult {
  const errors: Partial<Record<keyof LeadSourceFormValues, string>> = {};
  const clientName = values.clientName.trim();
  const name = values.name.trim();
  if (clientName.length === 0) {
    errors.clientName = "Pick a saved client location first.";
  } else if (clientName.length > 120) {
    errors.clientName = "Keep this to 120 characters or fewer.";
  }
  if (name.length === 0) {
    errors.name = "Give the source a name, for example Website contact form.";
  } else if (name.length > 80) {
    errors.name = "Keep this to 80 characters or fewer.";
  }
  if (!isLeadSourceKind(values.kind)) {
    errors.kind = "Choose a source type.";
  }
  if (Object.keys(errors).length > 0 || !isLeadSourceKind(values.kind)) {
    return { ok: false, errors };
  }
  return { ok: true, payload: { clientName, name, kind: values.kind } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTimestampOrNull(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isFinite(value) && value > 0);
}

function parseLeadSource(value: unknown): LeadSource | null {
  if (!isRecord(value)) return null;
  const {
    id,
    agencyId,
    clientId,
    clientName,
    name,
    kind,
    keyPrefix,
    defaultOwner,
    escalationTarget,
    slaMinutes,
    createdAt,
    lastUsedAt,
    revokedAt,
  } = value;
  if (
    typeof id !== "string" || id.length === 0 || id.length > 200 ||
    typeof agencyId !== "string" || agencyId.length === 0 || agencyId.length > 200 ||
    typeof clientId !== "string" || clientId.length === 0 || clientId.length > 200 ||
    typeof clientName !== "string" || clientName.length === 0 || clientName.length > 120 ||
    typeof name !== "string" || name.length === 0 || name.length > 80 ||
    !isLeadSourceKind(kind) ||
    typeof keyPrefix !== "string" || !/^lrk_[A-Za-z0-9_-]{4,16}$/.test(keyPrefix) ||
    typeof defaultOwner !== "string" || defaultOwner.length === 0 || defaultOwner.length > 120 ||
    typeof escalationTarget !== "string" || escalationTarget.length === 0 || escalationTarget.length > 120 ||
    typeof slaMinutes !== "number" || !Number.isInteger(slaMinutes) || slaMinutes < 1 || slaMinutes > 1440 ||
    typeof createdAt !== "number" || !Number.isFinite(createdAt) || createdAt <= 0 ||
    !isTimestampOrNull(lastUsedAt) ||
    !isTimestampOrNull(revokedAt)
  ) {
    return null;
  }
  return {
    id,
    agencyId,
    clientId,
    clientName,
    name,
    kind,
    keyPrefix,
    defaultOwner,
    escalationTarget,
    slaMinutes,
    createdAt,
    lastUsedAt,
    revokedAt,
  };
}

/** Fail closed: one malformed source rejects the whole payload. */
export function parseLeadSourcesBody(body: unknown): LeadSource[] | null {
  if (!isRecord(body) || body.ok !== true || !Array.isArray(body.sources)) return null;
  if (body.sources.length > 500) return null;
  const sources: LeadSource[] = [];
  for (const entry of body.sources) {
    const source = parseLeadSource(entry);
    if (source === null) return null;
    sources.push(source);
  }
  return sortLeadSources(sources);
}

const API_KEY_PATTERN = /^lrk_[A-Za-z0-9_-]{32,}$/;

/**
 * The create response is the only place the full API key appears. It is
 * parsed strictly so a malformed response can never show a fake key.
 */
export function parseCreatedLeadSource(
  body: unknown,
): { readonly source: LeadSource; readonly apiKey: string } | null {
  if (!isRecord(body) || body.ok !== true) return null;
  const source = parseLeadSource(body.source);
  if (source === null) return null;
  if (typeof body.apiKey !== "string" || !API_KEY_PATTERN.test(body.apiKey)) return null;
  if (!body.apiKey.startsWith(source.keyPrefix)) return null;
  return { source, apiKey: body.apiKey };
}

export function parseRevokedLeadSource(body: unknown): LeadSource | null {
  if (!isRecord(body) || body.ok !== true) return null;
  const source = parseLeadSource(body.source);
  if (source === null || source.revokedAt === null) return null;
  return source;
}

function sortLeadSources(sources: readonly LeadSource[]): LeadSource[] {
  return [...sources].sort(
    (a, b) =>
      a.clientName.localeCompare(b.clientName) ||
      a.name.localeCompare(b.name) ||
      a.createdAt - b.createdAt,
  );
}

/** Insert or replace by id, kept sorted by client then source name. */
export function applyLeadSource(
  sources: readonly LeadSource[],
  next: LeadSource,
): LeadSource[] {
  return sortLeadSources([...sources.filter((source) => source.id !== next.id), next]);
}

export function leadSourceStatusLabel(source: LeadSource): string {
  if (source.revokedAt !== null) return "Revoked";
  return source.lastUsedAt === null ? "Active, not used yet" : "Active";
}

export function leadSourceErrorMessage(status: number, code: string | null): string {
  if (status === 401) return "Your session has ended. Sign in again, then retry.";
  if (status === 403) {
    return "Only an agency admin can create or revoke lead source keys. Ask an agency admin.";
  }
  if (status === 404 && code === "client_not_found") {
    return "Save that client location first, then add a lead source for it.";
  }
  if (status === 404) return "That lead source no longer exists for your agency. Refresh the list.";
  if (status === 409 || code === "lead_source_exists") {
    return "An active lead source with that name already exists for this client.";
  }
  if (status === 429) return "Too many lead source changes. Wait a moment, then retry.";
  if (status === 503) return "Sign in is not configured on this deployment yet.";
  if (status === 400) return "Lead source details failed validation. Check every field, then retry.";
  return "Lead sources could not be saved. Check your connection, then retry.";
}
