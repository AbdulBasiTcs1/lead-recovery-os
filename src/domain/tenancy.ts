import type { Lead } from "./types";
import { roleCan, type TeamRole } from "./workspace";

/**
 * Tenant context for one authenticated request or background job.
 * The agency id always comes from the server side session or job
 * configuration, never from a client supplied payload field. That rule
 * is what stops one agency reading or writing another agency's leads.
 */
export interface TenantContext {
  readonly agencyId: string;
  readonly userId: string;
  readonly role: TeamRole;
  /** Client locations a client_viewer may see. Empty means agency wide roles only. */
  readonly clientIds: readonly string[];
}

export class TenantAccessError extends Error {
  readonly code = "tenant_access_denied";

  constructor(message: string) {
    super(message);
    this.name = "TenantAccessError";
  }
}

export function assertTenantContext(context: TenantContext): void {
  if (context.agencyId.trim().length === 0) {
    throw new TenantAccessError("A tenant context requires an agency id.");
  }
  if (context.userId.trim().length === 0) {
    throw new TenantAccessError("A tenant context requires a user id.");
  }
}

/** True when the lead belongs to the context agency and client scope. */
export function canAccessLead(context: TenantContext, lead: Lead): boolean {
  if (lead.agencyId !== context.agencyId) {
    return false;
  }
  if (context.role === "client_viewer") {
    return context.clientIds.includes(lead.clientId);
  }
  return true;
}

export function assertCanAccessLead(context: TenantContext, lead: Lead): void {
  assertTenantContext(context);
  if (!canAccessLead(context, lead)) {
    throw new TenantAccessError("Lead is outside the current agency scope.");
  }
}

export function assertPermission(context: TenantContext, permission: string): void {
  assertTenantContext(context);
  if (!roleCan(context.role, permission)) {
    throw new TenantAccessError(`Role ${context.role} cannot perform ${permission}.`);
  }
}

/** Filters a lead list down to what the context may see. Defence in depth. */
export function scopeLeadsToTenant(
  context: TenantContext,
  leads: readonly Lead[],
): Lead[] {
  assertTenantContext(context);
  return leads.filter((lead) => canAccessLead(context, lead));
}
