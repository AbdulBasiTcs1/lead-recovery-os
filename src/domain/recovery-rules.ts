/**
 * Agency recovery rules: the response standard an agency sets for its
 * leads. A rule names the response target, when to alert before the
 * deadline, who receives the escalation, how many recovery attempts are
 * allowed, and optional quiet hours when recovery messages must wait.
 * Rules are saved per agency. Leads still carry the target saved on the
 * lead itself until rules are applied at intake, and the panel says so.
 */
export interface AgencyRecoveryRule {
  readonly id: string;
  readonly agencyId: string;
  readonly name: string;
  readonly slaMinutes: number;
  readonly alertBeforeMinutes: number;
  readonly escalationTarget: string;
  readonly maxRecoveryAttempts: number;
  readonly quietHoursStart: string | null;
  readonly quietHoursEnd: string | null;
  readonly createdAt: number;
}

export const RULE_LIMITS = {
  slaMinutes: { min: 1, max: 1440 },
  maxRecoveryAttempts: { min: 1, max: 10 },
} as const;

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isQuietHoursTime(value: string): boolean {
  return TIME_PATTERN.test(value);
}

/**
 * Returns a plain error message, or null when the rule values are safe
 * to save. The alert must land before the deadline, and quiet hours are
 * either a complete start and end pair or not set at all.
 */
export function recoveryRuleValuesError(values: {
  readonly slaMinutes: number;
  readonly alertBeforeMinutes: number;
  readonly maxRecoveryAttempts: number;
  readonly quietHoursStart: string | null;
  readonly quietHoursEnd: string | null;
}): string | null {
  const { slaMinutes, alertBeforeMinutes, maxRecoveryAttempts } = values;
  if (
    !Number.isInteger(slaMinutes) ||
    slaMinutes < RULE_LIMITS.slaMinutes.min ||
    slaMinutes > RULE_LIMITS.slaMinutes.max
  ) {
    return "Set the response target between 1 and 1440 minutes.";
  }
  if (!Number.isInteger(alertBeforeMinutes) || alertBeforeMinutes < 0) {
    return "Set the alert time to 0 or more minutes before the deadline.";
  }
  if (alertBeforeMinutes >= slaMinutes) {
    return "The alert must come before the deadline, so alert minutes must be less than the response target.";
  }
  if (
    !Number.isInteger(maxRecoveryAttempts) ||
    maxRecoveryAttempts < RULE_LIMITS.maxRecoveryAttempts.min ||
    maxRecoveryAttempts > RULE_LIMITS.maxRecoveryAttempts.max
  ) {
    return "Allow between 1 and 10 recovery attempts.";
  }
  const { quietHoursStart, quietHoursEnd } = values;
  if ((quietHoursStart === null) !== (quietHoursEnd === null)) {
    return "Set both quiet hours start and end, or leave both empty.";
  }
  if (quietHoursStart !== null && quietHoursEnd !== null) {
    if (!isQuietHoursTime(quietHoursStart) || !isQuietHoursTime(quietHoursEnd)) {
      return "Use 24 hour times for quiet hours, for example 21:00 and 08:00.";
    }
    if (quietHoursStart === quietHoursEnd) {
      return "Quiet hours start and end cannot be the same time.";
    }
  }
  return null;
}

export function quietHoursLabel(rule: AgencyRecoveryRule): string {
  if (rule.quietHoursStart === null || rule.quietHoursEnd === null) {
    return "No quiet hours";
  }
  return `Quiet hours ${rule.quietHoursStart} to ${rule.quietHoursEnd}`;
}

export interface RecoveryRuleFormValues {
  readonly name: string;
  readonly slaMinutes: string;
  readonly alertBeforeMinutes: string;
  readonly escalationTarget: string;
  readonly maxRecoveryAttempts: string;
  readonly quietHoursStart: string;
  readonly quietHoursEnd: string;
}

export type RecoveryRuleFormResult =
  | {
      readonly ok: true;
      readonly payload: {
        readonly name: string;
        readonly slaMinutes: number;
        readonly alertBeforeMinutes: number;
        readonly escalationTarget: string;
        readonly maxRecoveryAttempts: number;
        readonly quietHoursStart: string | null;
        readonly quietHoursEnd: string | null;
      };
    }
  | {
      readonly ok: false;
      readonly errors: Readonly<Partial<Record<keyof RecoveryRuleFormValues, string>>>;
    };

function parseWholeNumber(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export function validateRecoveryRuleForm(
  values: RecoveryRuleFormValues,
): RecoveryRuleFormResult {
  const errors: Partial<Record<keyof RecoveryRuleFormValues, string>> = {};
  const name = values.name.trim();
  if (name.length === 0) errors.name = "Give the rule a name.";
  else if (name.length > 120) errors.name = "Keep the name to 120 characters or fewer.";

  const escalationTarget = values.escalationTarget.trim();
  if (escalationTarget.length === 0) {
    errors.escalationTarget = "Name who receives the escalation.";
  } else if (escalationTarget.length > 120) {
    errors.escalationTarget = "Keep the escalation target to 120 characters or fewer.";
  }

  const slaMinutes = parseWholeNumber(values.slaMinutes);
  if (slaMinutes === null) errors.slaMinutes = "Enter the response target in whole minutes.";
  const alertBeforeMinutes = parseWholeNumber(values.alertBeforeMinutes);
  if (alertBeforeMinutes === null) {
    errors.alertBeforeMinutes = "Enter whole minutes before the deadline, or 0 for no early alert.";
  }
  const maxRecoveryAttempts = parseWholeNumber(values.maxRecoveryAttempts);
  if (maxRecoveryAttempts === null) {
    errors.maxRecoveryAttempts = "Enter the maximum recovery attempts as a whole number.";
  }

  const quietHoursStart = values.quietHoursStart.trim() || null;
  const quietHoursEnd = values.quietHoursEnd.trim() || null;

  if (
    slaMinutes !== null &&
    alertBeforeMinutes !== null &&
    maxRecoveryAttempts !== null &&
    Object.keys(errors).length === 0
  ) {
    const valuesError = recoveryRuleValuesError({
      slaMinutes,
      alertBeforeMinutes,
      maxRecoveryAttempts,
      quietHoursStart,
      quietHoursEnd,
    });
    if (valuesError !== null) {
      if (valuesError.startsWith("Set the response target")) errors.slaMinutes = valuesError;
      else if (valuesError.startsWith("Allow between")) errors.maxRecoveryAttempts = valuesError;
      else if (valuesError.includes("quiet") || valuesError.includes("Quiet")) {
        errors.quietHoursStart = valuesError;
      } else errors.alertBeforeMinutes = valuesError;
    }
  }

  if (
    Object.keys(errors).length > 0 ||
    slaMinutes === null ||
    alertBeforeMinutes === null ||
    maxRecoveryAttempts === null
  ) {
    return { ok: false, errors };
  }
  return {
    ok: true,
    payload: {
      name,
      slaMinutes,
      alertBeforeMinutes,
      escalationTarget,
      maxRecoveryAttempts,
      quietHoursStart,
      quietHoursEnd,
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRule(value: unknown): AgencyRecoveryRule | null {
  if (!isRecord(value)) return null;
  const {
    id,
    agencyId,
    name,
    slaMinutes,
    alertBeforeMinutes,
    escalationTarget,
    maxRecoveryAttempts,
    quietHoursStart,
    quietHoursEnd,
    createdAt,
  } = value;
  if (
    typeof id !== "string" || id.length === 0 || id.length > 200 ||
    typeof agencyId !== "string" || agencyId.length === 0 || agencyId.length > 200 ||
    typeof name !== "string" || name.length === 0 || name.length > 120 ||
    typeof slaMinutes !== "number" ||
    typeof alertBeforeMinutes !== "number" ||
    typeof escalationTarget !== "string" ||
    escalationTarget.length === 0 || escalationTarget.length > 120 ||
    typeof maxRecoveryAttempts !== "number" ||
    (quietHoursStart !== null && typeof quietHoursStart !== "string") ||
    (quietHoursEnd !== null && typeof quietHoursEnd !== "string") ||
    typeof createdAt !== "number" || !Number.isFinite(createdAt) || createdAt <= 0 ||
    recoveryRuleValuesError({
      slaMinutes,
      alertBeforeMinutes,
      maxRecoveryAttempts,
      quietHoursStart: quietHoursStart as string | null,
      quietHoursEnd: quietHoursEnd as string | null,
    }) !== null
  ) {
    return null;
  }
  return {
    id,
    agencyId,
    name,
    slaMinutes,
    alertBeforeMinutes,
    escalationTarget,
    maxRecoveryAttempts,
    quietHoursStart: quietHoursStart as string | null,
    quietHoursEnd: quietHoursEnd as string | null,
    createdAt,
  };
}

/** Fail closed: one malformed rule rejects the whole payload. */
export function parseRecoveryRulesBody(body: unknown): AgencyRecoveryRule[] | null {
  if (!isRecord(body) || body.ok !== true || !Array.isArray(body.rules)) return null;
  if (body.rules.length > 500) return null;
  const rules: AgencyRecoveryRule[] = [];
  for (const entry of body.rules) {
    const rule = parseRule(entry);
    if (rule === null) return null;
    rules.push(rule);
  }
  return rules.sort((a, b) => a.name.localeCompare(b.name));
}

export function parseRecoveryRuleBody(body: unknown): AgencyRecoveryRule | null {
  if (!isRecord(body) || body.ok !== true) return null;
  return parseRule(body.rule);
}

export function applyCreatedRule(
  rules: readonly AgencyRecoveryRule[],
  created: AgencyRecoveryRule,
): AgencyRecoveryRule[] {
  return [...rules.filter((rule) => rule.id !== created.id), created].sort((a, b) =>
    a.name.localeCompare(b.name),
  );
}

export function removeRule(
  rules: readonly AgencyRecoveryRule[],
  removedId: string,
): AgencyRecoveryRule[] {
  return rules.filter((rule) => rule.id !== removedId);
}

export function recoveryRuleErrorMessage(status: number, code: string | null): string {
  if (status === 401) return "Your session has ended. Sign in again, then retry.";
  if (status === 403) {
    return "Only an agency admin can add or delete recovery rules. Ask an agency admin.";
  }
  if (status === 404) return "That recovery rule no longer exists for your agency.";
  if (status === 409 || code === "rule_exists") {
    return "A recovery rule with that name already exists for your agency.";
  }
  if (status === 429) return "Too many rule changes. Wait a moment, then retry.";
  if (status === 503) return "Sign in is not configured on this deployment yet.";
  if (status === 400) {
    return "Rule failed validation. Check the target, alert, attempts and quiet hours.";
  }
  return "Recovery rules could not be saved. Check your connection, then retry.";
}
