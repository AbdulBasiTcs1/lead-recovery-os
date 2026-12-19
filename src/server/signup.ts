import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  MAX_AGENCY_NAME_LENGTH,
  MAX_SIGNUP_PASSWORD_LENGTH,
  MIN_AGENCY_NAME_LENGTH,
  MIN_SIGNUP_PASSWORD_LENGTH,
} from "../domain/signup-form";
import { recordAuditEvent, type AuditRepository } from "./audit-repository";
import { hashPassword } from "./password";
import type { FixedWindowRateLimiter } from "./rate-limit";
import { createSessionToken, sessionCookieHeader } from "./session";
import type { RegisteredUser, UserRepository } from "./user-repository";

/**
 * Signup boundary. Creating a workspace makes one new agency and its
 * first agency_admin user, then issues the same signed session login
 * uses. The agency id is generated on the server from the agency name
 * plus a random suffix, so a signup can never claim an existing
 * agency id, and role or tenant fields in the payload are rejected.
 *
 * Honest limits: there is no email verification and no password reset
 * yet, because no email provider is connected. Registered users live
 * in memory today and reset on server restart, like the rest of the
 * live data. Operator configured users keep working unchanged, and a
 * signup email that matches one of them is refused.
 */

const NO_CONTROL_CHARACTERS = /^[^\u0000-\u001f\u007f]*$/;

const signupBodySchema = z
  .object({
    agencyName: z
      .string()
      .trim()
      .min(MIN_AGENCY_NAME_LENGTH)
      .max(MAX_AGENCY_NAME_LENGTH)
      .regex(NO_CONTROL_CHARACTERS),
    email: z.string().trim().toLowerCase().email().max(254),
    password: z.string().min(MIN_SIGNUP_PASSWORD_LENGTH).max(MAX_SIGNUP_PASSWORD_LENGTH),
  })
  .strict();

export interface SignupResult {
  readonly status: number;
  readonly body:
    | {
        readonly ok: true;
        readonly user: {
          readonly id: string;
          readonly email: string;
          readonly agencyId: string;
          readonly agencyName: string;
          readonly role: string;
        };
      }
    | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };
  readonly setCookie?: string;
  readonly retryAfterSeconds?: number;
}

function failure(status: number, code: string, message: string): SignupResult {
  return { status, body: { ok: false, error: { code, message } } };
}

/** Server generated agency id: readable slug plus a random suffix. */
export function agencyIdFromName(agencyName: string, suffix: string): string {
  const slug = agencyName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return `${slug.length > 0 ? slug : "agency"}-${suffix}`;
}

export async function handleSignup(input: {
  readonly body: unknown;
  readonly users: UserRepository;
  /** Emails already taken by operator configured users. */
  readonly reservedEmails: ReadonlySet<string>;
  readonly sessionSecret: string | undefined;
  readonly rateLimiter: FixedWindowRateLimiter;
  readonly clientAddress: string;
  readonly secureCookie: boolean;
  readonly audit?: AuditRepository;
  readonly nowSeconds?: number;
  readonly nowMs?: number;
}): Promise<SignupResult> {
  if (input.sessionSecret === undefined) {
    return failure(
      503,
      "auth_not_configured",
      "Authentication is not configured on this deployment yet.",
    );
  }
  const parsed = signupBodySchema.safeParse(input.body);
  if (!parsed.success) {
    return failure(
      400,
      "invalid_request",
      "Agency name, a valid email and a password of at least 12 characters are required.",
    );
  }
  const { agencyName, email, password } = parsed.data;

  const decision = input.rateLimiter.check(`${input.clientAddress}:${email}`);
  if (!decision.allowed) {
    return {
      ...failure(429, "rate_limited", "Too many attempts. Try again later."),
      retryAfterSeconds: decision.retryAfterSeconds,
    };
  }

  // Hash before the duplicate check so a taken email costs the same
  // work as a free one.
  const passwordHash = await hashPassword(password);
  if (input.reservedEmails.has(email)) {
    return failure(
      409,
      "email_unavailable",
      "That email cannot be used for a new workspace.",
    );
  }

  const user: RegisteredUser = {
    id: `user-${randomUUID()}`,
    email,
    agencyId: agencyIdFromName(agencyName, randomBytes(3).toString("hex")),
    agencyName,
    role: "agency_admin",
    clientIds: [],
    passwordHash,
    createdAt: input.nowMs ?? Date.now(),
  };
  const created = await input.users.create(user);
  if (created === null) {
    return failure(
      409,
      "email_unavailable",
      "That email cannot be used for a new workspace.",
    );
  }

  await recordAuditEvent(input.audit, {
    agencyId: created.agencyId,
    action: "workspace_created",
    actorUserId: created.id,
    actorRole: created.role,
    actorLabel: `${created.id} (agency admin)`,
    subjectType: "agency",
    subjectId: created.agencyId,
    subjectLabel: created.agencyName,
    detail: "Workspace created through signup. No email verification yet.",
    createdAt: created.createdAt,
  });

  const token = createSessionToken(
    {
      userId: created.id,
      agencyId: created.agencyId,
      role: created.role,
      clientIds: created.clientIds,
    },
    input.sessionSecret,
    input.nowSeconds,
  );
  return {
    status: 201,
    body: {
      ok: true,
      user: {
        id: created.id,
        email: created.email,
        agencyId: created.agencyId,
        agencyName: created.agencyName,
        role: created.role,
      },
    },
    setCookie: sessionCookieHeader(token, { secure: input.secureCookie }),
  };
}
