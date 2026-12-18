import { scopeLeadsToTenant } from "../domain/tenancy";
import type { Lead } from "../domain/types";
import type { LeadRepository } from "./lead-repository";
import { requireSession } from "./session";

export interface LeadsApiResult {
  readonly status: number;
  readonly body:
    | { readonly ok: true; readonly leads: readonly Lead[] }
    | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };
}

/**
 * Authenticated lead list. The agency scope comes from the verified
 * session, never from a query parameter, and results are filtered to
 * the tenant again before returning as defence in depth.
 */
export async function handleListLeads(
  repository: LeadRepository,
  input: {
    readonly cookieHeader: string | null;
    readonly sessionSecret: string | undefined;
    readonly nowSeconds?: number;
  },
): Promise<LeadsApiResult> {
  const guard = requireSession(
    input.cookieHeader,
    input.sessionSecret,
    "leads:read",
    input.nowSeconds,
  );
  if (!guard.ok) {
    return {
      status: guard.status,
      body: { ok: false, error: { code: guard.code, message: guard.message } },
    };
  }
  const leads = await repository.list(guard.context.agencyId);
  return { status: 200, body: { ok: true, leads: scopeLeadsToTenant(guard.context, leads) } };
}
