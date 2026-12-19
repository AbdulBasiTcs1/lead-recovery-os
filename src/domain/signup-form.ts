/**
 * Pure create workspace form logic shared by the login screen and its
 * tests. The server stays the authority: client validation only catches
 * obvious mistakes early, and error copy never confirms whether an
 * email already has an account beyond what signup must reveal.
 */

export interface SignupFormErrors {
  readonly agencyName?: string;
  readonly email?: string;
  readonly password?: string;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NO_CONTROL_CHARACTERS = /^[^\u0000-\u001f\u007f]*$/;
export const MIN_AGENCY_NAME_LENGTH = 2;
export const MAX_AGENCY_NAME_LENGTH = 80;
export const MIN_SIGNUP_PASSWORD_LENGTH = 12;
export const MAX_SIGNUP_PASSWORD_LENGTH = 256;
export const MAX_SIGNUP_EMAIL_LENGTH = 254;

export function validateSignupForm(
  agencyName: string,
  email: string,
  password: string,
): SignupFormErrors {
  const errors: { agencyName?: string; email?: string; password?: string } = {};
  const trimmedName = agencyName.trim();
  if (trimmedName.length === 0) {
    errors.agencyName = "Enter your agency name.";
  } else if (
    trimmedName.length < MIN_AGENCY_NAME_LENGTH ||
    trimmedName.length > MAX_AGENCY_NAME_LENGTH ||
    !NO_CONTROL_CHARACTERS.test(trimmedName)
  ) {
    errors.agencyName = "Agency name must be 2 to 80 characters.";
  }
  const trimmedEmail = email.trim();
  if (trimmedEmail.length === 0) {
    errors.email = "Enter your email address.";
  } else if (trimmedEmail.length > MAX_SIGNUP_EMAIL_LENGTH || !EMAIL_PATTERN.test(trimmedEmail)) {
    errors.email = "Enter a valid email address.";
  }
  if (password.length === 0) {
    errors.password = "Choose a password.";
  } else if (password.length < MIN_SIGNUP_PASSWORD_LENGTH) {
    errors.password = `Use at least ${MIN_SIGNUP_PASSWORD_LENGTH} characters. A short phrase works well.`;
  } else if (password.length > MAX_SIGNUP_PASSWORD_LENGTH) {
    errors.password = "Password is too long.";
  }
  return errors;
}

export function hasSignupFormErrors(errors: SignupFormErrors): boolean {
  return (
    errors.agencyName !== undefined ||
    errors.email !== undefined ||
    errors.password !== undefined
  );
}

/** Maps a signup API failure to plain copy. Unknown failures stay generic. */
export function signupErrorMessage(
  status: number,
  code: string | null,
  retryAfterSeconds: number | null,
): string {
  if (status === 409 || code === "email_unavailable") {
    return "That email cannot be used for a new workspace. Try signing in instead.";
  }
  if (status === 429 || code === "rate_limited") {
    if (retryAfterSeconds !== null && retryAfterSeconds > 0) {
      const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
      return `Too many attempts. Try again in about ${minutes} minute${minutes === 1 ? "" : "s"}.`;
    }
    return "Too many attempts. Try again later.";
  }
  if (status === 503 || code === "auth_not_configured") {
    return "Creating a workspace is not configured on this deployment yet. The demo workspace stays open without an account.";
  }
  if (status === 400 || code === "invalid_request") {
    return "Check the agency name, email and password, then try again.";
  }
  return "Your workspace was not created. Check your connection and try again.";
}
