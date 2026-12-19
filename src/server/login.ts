import { z } from "zod";
import { verifyPassword, MAX_PASSWORD_LENGTH } from "./password";
import type { FixedWindowRateLimiter } from "./rate-limit";
import {
  createSessionToken,
  requireSession,
  sessionCookieHeader,
  clearSessionCookieHeader,
} from "./session";

/**
 * Login boundary. Until the database and identity provider slice, the
 * operator configures workspace users through the
 * LEAD_RECOVERY_USERS_JSON environment variable: a JSON array of
 * { id, email, agencyId, role, clientIds, passwordHash } where
 * passwordHash comes from `npm run hash-password`. Plain passwords are
 * never stored or accepted from configuration.
 *
 * Failures are generic: unknown email and wrong password return the
 * same response, and an unknown email still runs a scrypt verify
 * against a dummy hash so timing does not reveal which emails exist.
 * Login attempts are rate limited per email and client address.
 */

const userSchema = z
  .object({
    id: z.string().trim().min(1).max(128),
    email: z.string().trim().toLowerCase().email().max(254),
    agencyId: z.string().trim().min(1).max(128),
    role: z.enum(["agency_admin", "operator", "client_viewer"]),
    clientIds: z.array(z.string().trim().min(1).max(128)).max(200).default([]),
    passwordHash: z.string().min(1).max(512),
  })
  .strict()
  .refine((user) => user.role !== "client_viewer" || user.clientIds.length > 0, {
    message: "client_viewer users need at least one clientId.",
  });

const usersSchema = z.array(userSchema).max(200);

export type ConfiguredUser = z.infer<typeof userSchema>;

/** Any user the login boundary can verify: configured or registered. */
export type LoginUser = Omit<ConfiguredUser, "clientIds"> & {
  readonly clientIds: readonly string[];
};

/** Parses configured users, returning null when unset or invalid. */
export function configuredUsers(
  env: Readonly<Record<string, string | undefined>> = process.env,
): readonly ConfiguredUser[] | null {
  const raw = env.LEAD_RECOVERY_USERS_JSON;
  if (!raw) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  const result = usersSchema.safeParse(parsed);
  if (!result.success || result.data.length === 0) {
    return null;
  }
  const emails = new Set<string>();
  for (const user of result.data) {
    if (emails.has(user.email)) {
      return null;
    }
    emails.add(user.email);
  }
  return result.data;
}

// A real scrypt hash of a random throwaway value, used only to spend
// the same verify time for unknown emails. It matches no password
// anyone can sign in with because no user record carries it.
const DUMMY_HASH =
  "scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

const loginBodySchema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(254),
    password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
  })
  .strict();

export interface LoginResult {
  readonly status: number;
  readonly body:
    | {
        readonly ok: true;
        readonly user: {
          readonly id: string;
          readonly email: string;
          readonly agencyId: string;
          readonly role: string;
        };
      }
    | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };
  readonly setCookie?: string;
  readonly retryAfterSeconds?: number;
}

function failure(status: number, code: string, message: string): LoginResult {
  return { status, body: { ok: false, error: { code, message } } };
}

export async function handleLogin(input: {
  readonly body: unknown;
  readonly users: readonly LoginUser[] | null;
  readonly sessionSecret: string | undefined;
  readonly rateLimiter: FixedWindowRateLimiter;
  readonly clientAddress: string;
  readonly secureCookie: boolean;
  readonly nowSeconds?: number;
}): Promise<LoginResult> {
  if (input.sessionSecret === undefined || input.users === null) {
    return failure(
      503,
      "auth_not_configured",
      "Authentication is not configured on this deployment yet.",
    );
  }
  const parsed = loginBodySchema.safeParse(input.body);
  if (!parsed.success) {
    return failure(400, "invalid_request", "Email and password are required.");
  }
  const { email, password } = parsed.data;

  const decision = input.rateLimiter.check(`${input.clientAddress}:${email}`);
  if (!decision.allowed) {
    return {
      ...failure(429, "rate_limited", "Too many sign in attempts. Try again later."),
      retryAfterSeconds: decision.retryAfterSeconds,
    };
  }

  const user = input.users.find((candidate) => candidate.email === email);
  const passwordOk = await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !passwordOk) {
    return failure(401, "invalid_credentials", "Email or password is incorrect.");
  }

  const token = createSessionToken(
    {
      userId: user.id,
      agencyId: user.agencyId,
      role: user.role,
      clientIds: user.clientIds,
    },
    input.sessionSecret,
    input.nowSeconds,
  );
  return {
    status: 200,
    body: {
      ok: true,
      user: { id: user.id, email: user.email, agencyId: user.agencyId, role: user.role },
    },
    setCookie: sessionCookieHeader(token, { secure: input.secureCookie }),
  };
}

export function handleLogout(secureCookie: boolean): {
  readonly status: number;
  readonly body: { readonly ok: true };
  readonly setCookie: string;
} {
  return {
    status: 200,
    body: { ok: true },
    setCookie: clearSessionCookieHeader(secureCookie),
  };
}

export function handleMe(input: {
  readonly cookieHeader: string | null;
  readonly sessionSecret: string | undefined;
  readonly nowSeconds?: number;
}): {
  readonly status: number;
  readonly body:
    | {
        readonly ok: true;
        readonly user: {
          readonly id: string;
          readonly agencyId: string;
          readonly role: string;
          readonly clientIds: readonly string[];
        };
      }
    | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };
} {
  const guard = requireSession(input.cookieHeader, input.sessionSecret, undefined, input.nowSeconds);
  if (!guard.ok) {
    return {
      status: guard.status,
      body: { ok: false, error: { code: guard.code, message: guard.message } },
    };
  }
  return {
    status: 200,
    body: {
      ok: true,
      user: {
        id: guard.claims.userId,
        agencyId: guard.claims.agencyId,
        role: guard.claims.role,
        clientIds: guard.claims.clientIds,
      },
    },
  };
}
