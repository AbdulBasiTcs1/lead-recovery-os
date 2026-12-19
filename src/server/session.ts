import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { TenantContext } from "../domain/tenancy";
import { roleCan, type TeamRole } from "../domain/workspace";
import { sessionRevocation } from "./session-revocation";

/**
 * Signed session tokens for the agency workspace.
 *
 * A token is `v1.<base64url payload>.<base64url HMAC-SHA256 signature>`.
 * The payload carries only ids, role and client scope, never personal
 * data. Verification fails closed on any structural, signature, expiry
 * or claim problem, and callers get one generic error so attackers
 * cannot probe which check failed.
 *
 * Tokens are issued by the login boundary in src/server/login.ts
 * after password verification. Signup, password reset and identity
 * provider login are later slices.
 */

export const SESSION_COOKIE_NAME = "lead-recovery-session";
export const DEFAULT_SESSION_TTL_SECONDS = 8 * 60 * 60;
const MIN_SECRET_LENGTH = 32;
const MAX_TOKEN_LENGTH = 4096;
const CLOCK_SKEW_SECONDS = 60;

export interface SessionClaims {
  readonly userId: string;
  readonly agencyId: string;
  readonly role: TeamRole;
  readonly clientIds: readonly string[];
  readonly issuedAtSeconds: number;
  readonly issuedAtMs: number;
  readonly expiresAtSeconds: number;
  readonly sessionId: string;
}

export interface SessionInput {
  readonly userId: string;
  readonly agencyId: string;
  readonly role: TeamRole;
  readonly clientIds?: readonly string[];
}

export class SessionConfigError extends Error {
  readonly code = "session_not_configured";

  constructor(message: string) {
    super(message);
    this.name = "SessionConfigError";
  }
}

const claimsSchema = z
  .object({
    sub: z.string().trim().min(1).max(128),
    agencyId: z.string().trim().min(1).max(128),
    role: z.enum(["agency_admin", "operator", "client_viewer"]),
    clientIds: z.array(z.string().trim().min(1).max(128)).max(200),
    iat: z.number().int().nonnegative(),
    iatMs: z.number().int().nonnegative(),
    exp: z.number().int().positive(),
    jti: z.string().trim().min(1).max(128),
  })
  .strict();

function assertSecret(secret: string | undefined): asserts secret is string {
  if (secret === undefined || secret.length < MIN_SECRET_LENGTH) {
    throw new SessionConfigError(
      `Session secret must be configured with at least ${MIN_SECRET_LENGTH} characters.`,
    );
  }
}

/** Returns the configured secret, or undefined when auth is not set up. */
export function configuredSessionSecret(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  const secret = env.SESSION_SECRET;
  return secret !== undefined && secret.length >= MIN_SECRET_LENGTH
    ? secret
    : undefined;
}

function sign(payloadPart: string, secret: string): Buffer {
  return createHmac("sha256", secret).update(`v1.${payloadPart}`).digest();
}

export function createSessionToken(
  input: SessionInput,
  secret: string,
  nowSeconds?: number,
  ttlSeconds: number = DEFAULT_SESSION_TTL_SECONDS,
): string {
  assertSecret(secret);
  const issuedAtMs = nowSeconds === undefined ? Date.now() : nowSeconds * 1000;
  const issuedAtSeconds = Math.floor(issuedAtMs / 1000);
  if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0 || ttlSeconds > 7 * 24 * 60 * 60) {
    throw new SessionConfigError("Session lifetime must be between 1 second and 7 days.");
  }
  const payload = claimsSchema.parse({
    sub: input.userId,
    agencyId: input.agencyId,
    role: input.role,
    clientIds: [...(input.clientIds ?? [])],
    iat: issuedAtSeconds,
    iatMs: issuedAtMs,
    exp: issuedAtSeconds + ttlSeconds,
    jti: randomUUID(),
  });
  const payloadPart = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signaturePart = sign(payloadPart, secret).toString("base64url");
  return `v1.${payloadPart}.${signaturePart}`;
}

export type SessionVerification =
  | { readonly ok: true; readonly claims: SessionClaims }
  | { readonly ok: false; readonly code: "invalid_session" };

const INVALID: SessionVerification = { ok: false, code: "invalid_session" };

export function verifySessionToken(
  token: string | null | undefined,
  secret: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): SessionVerification {
  assertSecret(secret);
  if (!token || token.length > MAX_TOKEN_LENGTH) {
    return INVALID;
  }
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1" || !parts[1] || !parts[2]) {
    return INVALID;
  }
  const expected = sign(parts[1], secret);
  let provided: Buffer;
  try {
    provided = Buffer.from(parts[2], "base64url");
  } catch {
    return INVALID;
  }
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return INVALID;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as unknown;
  } catch {
    return INVALID;
  }
  const parsed = claimsSchema.safeParse(raw);
  if (!parsed.success) {
    return INVALID;
  }
  const claims = parsed.data;
  if (claims.exp <= nowSeconds || claims.iat > nowSeconds + CLOCK_SKEW_SECONDS) {
    return INVALID;
  }
  if (claims.role === "client_viewer" && claims.clientIds.length === 0) {
    return INVALID;
  }
  return {
    ok: true,
    claims: {
      userId: claims.sub,
      agencyId: claims.agencyId,
      role: claims.role,
      clientIds: claims.clientIds,
      issuedAtSeconds: claims.iat,
      issuedAtMs: claims.iatMs,
      expiresAtSeconds: claims.exp,
      sessionId: claims.jti,
    },
  };
}

export function tenantContextFromClaims(claims: SessionClaims): TenantContext {
  return {
    agencyId: claims.agencyId,
    userId: claims.userId,
    role: claims.role,
    clientIds: claims.clientIds,
  };
}

export function sessionCookieHeader(
  token: string,
  options: { readonly secure: boolean; readonly maxAgeSeconds?: number },
): string {
  const maxAge = options.maxAgeSeconds ?? DEFAULT_SESSION_TTL_SECONDS;
  const parts = [
    `${SESSION_COOKIE_NAME}=${token}`,
    "Path=/",
    `Max-Age=${maxAge}`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (options.secure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function clearSessionCookieHeader(secure: boolean): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/",
    "Max-Age=0",
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (secure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function sessionTokenFromCookieHeader(
  cookieHeader: string | null | undefined,
): string | null {
  if (!cookieHeader) {
    return null;
  }
  for (const part of cookieHeader.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === SESSION_COOKIE_NAME) {
      const value = rest.join("=").trim();
      return value.length > 0 ? value : null;
    }
  }
  return null;
}

export type SessionGuardResult =
  | { readonly ok: true; readonly context: TenantContext; readonly claims: SessionClaims }
  | {
      readonly ok: false;
      readonly status: 401 | 403 | 503;
      readonly code: "authentication_required" | "permission_denied" | "auth_not_configured";
      readonly message: string;
    };

/**
 * Route guard: resolves the tenant context from the session cookie and
 * optionally checks one permission. Fails closed with 503 when no
 * session secret is configured, so protected routes never run open.
 */
export function requireSession(
  cookieHeader: string | null | undefined,
  secret: string | undefined,
  permission?: string,
  nowSeconds?: number,
): SessionGuardResult {
  if (secret === undefined) {
    return {
      ok: false,
      status: 503,
      code: "auth_not_configured",
      message: "Authentication is not configured on this deployment yet.",
    };
  }
  const verified = verifySessionToken(
    sessionTokenFromCookieHeader(cookieHeader),
    secret,
    nowSeconds,
  );
  if (
    !verified.ok ||
    sessionRevocation.isRevoked(verified.claims.userId, verified.claims.issuedAtMs)
  ) {
    // A removed member or a member whose role changed loses existing
    // sessions at once, not at token expiry. Same generic error.
    return {
      ok: false,
      status: 401,
      code: "authentication_required",
      message: "Sign in required.",
    };
  }
  if (permission !== undefined && !roleCan(verified.claims.role, permission)) {
    return {
      ok: false,
      status: 403,
      code: "permission_denied",
      message: "Your role cannot perform this action.",
    };
  }
  return {
    ok: true,
    context: tenantContextFromClaims(verified.claims),
    claims: verified.claims,
  };
}
