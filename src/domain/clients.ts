/**
 * Client locations for the signed in agency. A client location is the
 * local business the agency generates leads for, with the default owner,
 * escalation target and response target new leads for that client use.
 * The agency id always comes from the server session, never the payload.
 */
export interface ClientLocation {
  readonly id: string;
  readonly agencyId: string;
  readonly name: string;
  readonly defaultOwner: string;
  readonly escalationTarget: string;
  readonly slaMinutes: number;
  readonly createdAt: number;
}

export interface ClientFormValues {
  readonly name: string;
  readonly defaultOwner: string;
  readonly escalationTarget: string;
  readonly slaMinutes: string;
}

export type ClientFormResult =
  | {
      readonly ok: true;
      readonly payload: {
        readonly name: string;
        readonly defaultOwner: string;
        readonly escalationTarget: string;
        readonly slaMinutes: number;
      };
    }
  | { readonly ok: false; readonly errors: Readonly<Partial<Record<keyof ClientFormValues, string>>> };

const TEXT_LIMITS: Readonly<Record<"name" | "defaultOwner" | "escalationTarget", number>> = {
  name: 120,
  defaultOwner: 120,
  escalationTarget: 120,
};

export function validateClientForm(values: ClientFormValues): ClientFormResult {
  const errors: Partial<Record<keyof ClientFormValues, string>> = {};
  const cleaned = {
    name: values.name.trim(),
    defaultOwner: values.defaultOwner.trim(),
    escalationTarget: values.escalationTarget.trim(),
  };
  for (const field of ["name", "defaultOwner", "escalationTarget"] as const) {
    if (cleaned[field].length === 0) {
      errors[field] = "This field is required.";
    } else if (cleaned[field].length > TEXT_LIMITS[field]) {
      errors[field] = `Keep this to ${TEXT_LIMITS[field]} characters or fewer.`;
    }
  }
  const slaMinutes = Number(values.slaMinutes);
  if (!Number.isInteger(slaMinutes) || slaMinutes < 1 || slaMinutes > 1440) {
    errors.slaMinutes = "Response target must be a whole number of minutes from 1 to 1440.";
  }
  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, payload: { ...cleaned, slaMinutes } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseClient(value: unknown): ClientLocation | null {
  if (!isRecord(value)) return null;
  const { id, agencyId, name, defaultOwner, escalationTarget, slaMinutes, createdAt } = value;
  if (
    typeof id !== "string" || id.length === 0 || id.length > 200 ||
    typeof agencyId !== "string" || agencyId.length === 0 || agencyId.length > 200 ||
    typeof name !== "string" || name.length === 0 || name.length > 120 ||
    typeof defaultOwner !== "string" || defaultOwner.length === 0 || defaultOwner.length > 120 ||
    typeof escalationTarget !== "string" || escalationTarget.length === 0 || escalationTarget.length > 120 ||
    typeof slaMinutes !== "number" || !Number.isInteger(slaMinutes) || slaMinutes < 1 || slaMinutes > 1440 ||
    typeof createdAt !== "number" || !Number.isFinite(createdAt) || createdAt <= 0
  ) {
    return null;
  }
  return { id, agencyId, name, defaultOwner, escalationTarget, slaMinutes, createdAt };
}

/** Fail closed: one malformed client rejects the whole payload. */
export function parseClientsBody(body: unknown): ClientLocation[] | null {
  if (!isRecord(body) || body.ok !== true || !Array.isArray(body.clients)) return null;
  if (body.clients.length > 500) return null;
  const clients: ClientLocation[] = [];
  for (const entry of body.clients) {
    const client = parseClient(entry);
    if (client === null) return null;
    clients.push(client);
  }
  return clients.sort((a, b) => a.name.localeCompare(b.name));
}

export function parseCreatedClient(body: unknown): ClientLocation | null {
  if (!isRecord(body) || body.ok !== true) return null;
  return parseClient(body.client);
}

/** Insert or replace by id, kept sorted by name. */
export function applyCreatedClient(
  clients: readonly ClientLocation[],
  created: ClientLocation,
): ClientLocation[] {
  return [...clients.filter((client) => client.id !== created.id), created].sort((a, b) =>
    a.name.localeCompare(b.name),
  );
}

export function clientErrorMessage(status: number, code: string | null): string {
  if (status === 401) return "Your session has ended. Sign in again, then retry.";
  if (status === 403) return "Your role cannot manage client locations. Ask an agency admin.";
  if (status === 409 || code === "client_exists") {
    return "A client location with that name already exists for your agency.";
  }
  if (status === 429) return "Too many client changes. Wait a moment, then retry.";
  if (status === 503) return "Sign in is not configured on this deployment yet.";
  if (status === 400) return "Client details failed validation. Check every field, then retry.";
  return "Client locations could not be saved. Check your connection, then retry.";
}
