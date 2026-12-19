import type { AgencyAuditEvent } from "../domain/audit-log";
import type { AuditRepository } from "./audit-repository";
import { requireSession } from "./session";

export const DEFAULT_AUDIT_LIMIT = 100;
export const MAX_AUDIT_LIMIT = 200;

export interface AuditApiResult {
  readonly status: number;
  readonly body:
    | { readonly ok: true; readonly events: readonly AgencyAuditEvent[] }
    | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };
}

function error(status: number, code: string, message: string): AuditApiResult {
  return { status, body: { ok: false, error: { code, message } } };
}

/**
 * Audit events for the session agency only, newest first. Requires
 * audit:read (agency admin and operator), so client viewers get 403.
 * The only accepted query parameter is limit, a whole number from 1
 * to 200; anything else is rejected with 400 instead of being read
 * blindly, and the agency scope never comes from the query string.
 */
export async function handleListAuditEvents(
  repository: AuditRepository,
  input: {
    readonly cookieHeader: string | null;
    readonly sessionSecret: string | undefined;
    readonly searchParams?: URLSearchParams;
    readonly nowSeconds?: number;
  },
): Promise<AuditApiResult> {
  const guard = requireSession(
    input.cookieHeader,
    input.sessionSecret,
    "audit:read",
    input.nowSeconds,
  );
  if (!guard.ok) return error(guard.status, guard.code, guard.message);

  let limit = DEFAULT_AUDIT_LIMIT;
  const params = input.searchParams;
  if (params !== undefined) {
    for (const key of params.keys()) {
      if (key !== "limit") {
        return error(400, "invalid_query", "Only the limit query parameter is accepted.");
      }
    }
    const limits = params.getAll("limit");
    if (limits.length > 1) {
      return error(400, "invalid_limit", "Send limit once, as a whole number from 1 to 200.");
    }
    if (limits.length === 1) {
      const raw = limits[0] ?? "";
      if (!/^\d+$/.test(raw)) {
        return error(400, "invalid_limit", "Limit must be a whole number from 1 to 200.");
      }
      const parsed = Number(raw);
      if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_AUDIT_LIMIT) {
        return error(400, "invalid_limit", "Limit must be a whole number from 1 to 200.");
      }
      limit = parsed;
    }
  }

  const events = await repository.list(guard.context.agencyId, limit);
  return {
    status: 200,
    body: {
      ok: true,
      // Defence in depth: never return another agency event, even if
      // a repository implementation returned one by mistake.
      events: events.filter((event) => event.agencyId === guard.context.agencyId),
    },
  };
}
