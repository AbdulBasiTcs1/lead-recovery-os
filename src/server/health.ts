import packageJson from "../../package.json";
import { configuredUsers } from "./login";
import { configuredSessionSecret } from "./session";
import {
  parseSweepScheduleConfig,
  SWEEP_INTERVAL_ENV,
} from "./sweep-scheduler";

/**
 * Deployment health and readiness report for GET /api/health.
 *
 * The report is safe to expose without a session because it carries
 * booleans and fixed labels only: never a secret value, a user email,
 * a user count, an agency id or any customer data. It answers two
 * different questions honestly:
 *
 * - status: is this process up and is its configuration usable?
 *   "degraded" means something the operator set is missing or invalid
 *   and a protected surface will fail closed until it is fixed.
 * - readyForRealCustomerData: always false today. Live data lives in
 *   process memory and resets on restart, and no email or AI provider
 *   is connected. A green status must never be read as production
 *   readiness for real customers.
 */

export interface HealthReport {
  readonly status: "ok" | "degraded";
  readonly version: string;
  readonly timestamp: string;
  readonly readyForRealCustomerData: false;
  readonly checks: {
    readonly sessionSecret: {
      readonly configured: boolean;
    };
    readonly operatorUsers: {
      readonly configured: boolean;
      readonly valid: boolean;
    };
    readonly automaticTimerCheck: {
      readonly enabled: boolean;
      readonly intervalSeconds: number | null;
      readonly configValid: boolean;
    };
    readonly persistence: {
      readonly mode: "in_memory";
      readonly durable: false;
    };
    readonly providers: {
      readonly email: "not_connected";
      readonly aiDrafts: "not_connected";
    };
  };
  readonly warnings: readonly string[];
}

export function buildHealthReport(
  env: Readonly<Record<string, string | undefined>> = process.env,
  now: Date = new Date(),
): HealthReport {
  const warnings: string[] = [];

  const sessionSecretConfigured = configuredSessionSecret(env) !== undefined;
  if (!sessionSecretConfigured) {
    warnings.push(
      "SESSION_SECRET is missing or shorter than 32 characters. " +
        "Protected routes fail closed with 503 until it is set.",
    );
  }

  const operatorUsersConfigured = Boolean(env.LEAD_RECOVERY_USERS_JSON);
  const operatorUsersValid = configuredUsers(env) !== null;
  if (operatorUsersConfigured && !operatorUsersValid) {
    warnings.push(
      "LEAD_RECOVERY_USERS_JSON is set but invalid. Operator configured " +
        "login fails closed until it is fixed.",
    );
  }

  const sweep = parseSweepScheduleConfig(env[SWEEP_INTERVAL_ENV]);
  if (sweep.configError !== null) {
    warnings.push(sweep.configError);
  }

  warnings.push(
    "Live data is stored in process memory and resets on server " +
      "restart. Do not put real customer data in this deployment yet.",
  );
  warnings.push(
    "No email or AI provider is connected. Alerts and approved " +
      "messages queue honestly instead of sending.",
  );

  const degraded =
    !sessionSecretConfigured ||
    (operatorUsersConfigured && !operatorUsersValid) ||
    sweep.configError !== null;

  return {
    status: degraded ? "degraded" : "ok",
    version: packageJson.version,
    timestamp: now.toISOString(),
    readyForRealCustomerData: false,
    checks: {
      sessionSecret: { configured: sessionSecretConfigured },
      operatorUsers: {
        configured: operatorUsersConfigured,
        valid: operatorUsersValid,
      },
      automaticTimerCheck: {
        enabled: sweep.enabled,
        intervalSeconds: sweep.intervalSeconds,
        configValid: sweep.configError === null,
      },
      persistence: { mode: "in_memory", durable: false },
      providers: { email: "not_connected", aiDrafts: "not_connected" },
    },
    warnings,
  };
}
