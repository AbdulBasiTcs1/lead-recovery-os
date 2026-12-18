/**
 * Pure login form logic shared by the login screen and its tests.
 * The server stays the authority: client validation only catches
 * obvious mistakes early, and error copy never reveals whether an
 * email exists.
 */

export interface LoginFormErrors {
  readonly email?: string;
  readonly password?: string;
}

export interface SessionIdentity {
  readonly id: string;
  readonly email: string | null;
  readonly agencyId: string;
  readonly role: string;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const MAX_EMAIL_LENGTH = 254;
export const MAX_PASSWORD_LENGTH = 256;

export function validateLoginForm(email: string, password: string): LoginFormErrors {
  const errors: { email?: string; password?: string } = {};
  const trimmedEmail = email.trim();
  if (trimmedEmail.length === 0) {
    errors.email = "Enter your email address.";
  } else if (trimmedEmail.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(trimmedEmail)) {
    errors.email = "Enter a valid email address.";
  }
  if (password.length === 0) {
    errors.password = "Enter your password.";
  } else if (password.length > MAX_PASSWORD_LENGTH) {
    errors.password = "Password is too long.";
  }
  return errors;
}

export function hasLoginFormErrors(errors: LoginFormErrors): boolean {
  return errors.email !== undefined || errors.password !== undefined;
}

/** Maps a login API failure to plain copy. Unknown failures stay generic. */
export function loginErrorMessage(status: number, code: string | null, retryAfterSeconds: number | null): string {
  if (status === 401 || code === "invalid_credentials") {
    return "Email or password is incorrect. Check both and try again.";
  }
  if (status === 429 || code === "rate_limited") {
    if (retryAfterSeconds !== null && retryAfterSeconds > 0) {
      const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
      return `Too many sign in attempts. Try again in about ${minutes} minute${minutes === 1 ? "" : "s"}.`;
    }
    return "Too many sign in attempts. Try again later.";
  }
  if (status === 503 || code === "auth_not_configured") {
    return "Sign in is not configured on this deployment yet. The demo workspace stays open without an account.";
  }
  if (status === 400 || code === "invalid_request") {
    return "Enter your email and password, then try again.";
  }
  return "Sign in did not complete. Check your connection and try again.";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * Parses the success body of POST /api/auth/login (email present) and
 * GET /api/auth/me (no email in session claims). Returns null for any
 * other shape so a malformed response can never fake a signed in state.
 */
export function parseSessionIdentity(body: unknown): SessionIdentity | null {
  if (!isRecord(body) || body.ok !== true || !isRecord(body.user)) {
    return null;
  }
  const id = readString(body.user, "id");
  const agencyId = readString(body.user, "agencyId");
  const role = readString(body.user, "role");
  if (id === null || agencyId === null || role === null) {
    return null;
  }
  return { id, email: readString(body.user, "email"), agencyId, role };
}

/** Extracts the server error code from an API failure body, if present. */
export function parseApiErrorCode(body: unknown): string | null {
  if (!isRecord(body) || body.ok !== false || !isRecord(body.error)) {
    return null;
  }
  return readString(body.error, "code");
}

export function roleLabel(role: string): string {
  if (role === "agency_admin") return "Agency admin";
  if (role === "operator") return "Operator";
  if (role === "client_viewer") return "Client viewer";
  return role;
}
