import { describe, expect, it } from "vitest";
import {
  parseQueuedAlertsBody,
  parseSweepRun,
  queuedAlertStatusLabel,
  sweepErrorMessage,
  sweepSummaryMessage,
} from "../src/domain/sweep-panel";
import type { Lead } from "../src/domain/types";
import { InMemoryLeadRepository } from "../src/server/lead-repository";
import { InMemoryNotificationOutbox } from "../src/server/notifications";
import { FixedWindowRateLimiter } from "../src/server/rate-limit";
import { createSessionToken, SESSION_COOKIE_NAME } from "../src/server/session";
import { handleListQueuedAlerts, handleRunEscalationSweep } from "../src/server/sweep-api";

const SECRET = "test-session-secret-with-enough-length-123456";
const NOW_SECONDS = 1_800_000_000;
const NOW_MS = NOW_SECONDS * 1000;

function cookieFor(role: "agency_admin" | "operator" | "client_viewer", agencyId = "agency-a") {
  const token = createSessionToken(
    {
      userId: "user-1",
      agencyId,
      role,
      clientIds: role === "client_viewer" ? ["client-bright-dental"] : [],
    },
    SECRET,
    NOW_SECONDS,
  );
  return `${SESSION_COOKIE_NAME}=${token}`;
}

function makeLead(partial: Partial<Lead>): Lead {
  return {
    id: "lead-1",
    agencyId: "agency-a",
    clientId: "client-bright-dental",
    clientName: "Bright Dental",
    leadName: "Emma W.",
    enquiry: "Teeth whitening",
    source: "manual_entry",
    sourceLabel: "Manual entry",
    channelLabel: "Manual",
    owner: "Sara Khan",
    escalationTarget: "Practice Manager",
    status: "awaiting_response",
    receivedAt: NOW_MS - 10 * 60_000,
    deadlineAt: NOW_MS - 5 * 60_000,
    alertedAt: NOW_MS - 10 * 60_000,
    escalatedAt: null,
    recoverySentAt: null,
    respondedAt: null,
    bookedAt: null,
    sequenceStep: 0,
    recoveryRuleName: null,
    alertBeforeMinutes: 3,
    maxRecoveryAttempts: null,
    messageDraft: "Hello Emma.",
    demo: false,
    ...partial,
  };
}

function run(
  repository: InMemoryLeadRepository,
  outbox: InMemoryNotificationOutbox,
  overrides: Partial<Parameters<typeof handleRunEscalationSweep>[2]> = {},
) {
  return handleRunEscalationSweep(repository, outbox, {
    cookieHeader: cookieFor("operator"),
    sessionSecret: SECRET,
    nowSeconds: NOW_SECONDS + 60,
    nowMs: NOW_MS,
    ...overrides,
  });
}

describe("operator escalation sweep", () => {
  it("escalates breached leads for the session agency and queues honest alerts", async () => {
    const repository = new InMemoryLeadRepository();
    const outbox = new InMemoryNotificationOutbox();
    await repository.create(makeLead({}), "key-1");
    await repository.create(makeLead({ id: "other", agencyId: "agency-b" }), "key-2");

    const result = await run(repository, outbox);
    expect(result.status).toBe(200);
    if (!result.body.ok) throw new Error("expected ok");
    expect(result.body.sweep).toEqual({ scanned: 1, alerted: 0, escalated: 1 });
    expect(result.body.queuedAlerts).toHaveLength(1);
    expect(result.body.queuedAlerts[0]).toMatchObject({
      leadId: "lead-1",
      kind: "escalation_alert",
      recipient: "Practice Manager",
      status: "queued",
    });
    // The other agency lead is untouched and invisible.
    await expect(repository.getById("agency-b", "other")).resolves.toMatchObject({
      escalatedAt: null,
    });
    await expect(outbox.list("agency-b")).resolves.toEqual([]);
  });

  it("is idempotent across repeated runs", async () => {
    const repository = new InMemoryLeadRepository();
    const outbox = new InMemoryNotificationOutbox();
    await repository.create(makeLead({}), "key-1");

    await run(repository, outbox);
    const second = await run(repository, outbox, { nowMs: NOW_MS + 60_000 });
    expect(second.status).toBe(200);
    if (!second.body.ok) throw new Error("expected ok");
    expect(second.body.sweep).toEqual({ scanned: 1, alerted: 0, escalated: 0 });
    expect(second.body.queuedAlerts).toHaveLength(1);
  });

  it("fails closed without a session, a secret or the jobs permission", async () => {
    const repository = new InMemoryLeadRepository();
    const outbox = new InMemoryNotificationOutbox();
    await repository.create(makeLead({}), "key-1");

    await expect(run(repository, outbox, { cookieHeader: null })).resolves.toMatchObject({
      status: 401,
    });
    await expect(
      run(repository, outbox, { sessionSecret: undefined }),
    ).resolves.toMatchObject({ status: 503 });
    await expect(
      run(repository, outbox, { cookieHeader: cookieFor("client_viewer") }),
    ).resolves.toMatchObject({ status: 403 });
    // Nothing escalated behind any of the rejected calls.
    await expect(repository.getById("agency-a", "lead-1")).resolves.toMatchObject({
      escalatedAt: null,
    });
  });

  it("rate limits repeated runs per agency user", async () => {
    const repository = new InMemoryLeadRepository();
    const outbox = new InMemoryNotificationOutbox();
    const rateLimiter = new FixedWindowRateLimiter(1, 60_000);

    await expect(run(repository, outbox, { rateLimiter })).resolves.toMatchObject({
      status: 200,
    });
    const limited = await run(repository, outbox, { rateLimiter });
    expect(limited.status).toBe(429);
    expect(limited.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("lists queued alerts only for the session agency and leads readers", async () => {
    const repository = new InMemoryLeadRepository();
    const outbox = new InMemoryNotificationOutbox();
    await repository.create(makeLead({}), "key-1");
    await run(repository, outbox);

    const listed = await handleListQueuedAlerts(outbox, {
      cookieHeader: cookieFor("operator"),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
    });
    expect(listed.status).toBe(200);
    if (!listed.body.ok) throw new Error("expected ok");
    expect(listed.body.queuedAlerts).toHaveLength(1);

    const otherAgency = await handleListQueuedAlerts(outbox, {
      cookieHeader: cookieFor("operator", "agency-b"),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
    });
    if (!otherAgency.body.ok) throw new Error("expected ok");
    expect(otherAgency.body.queuedAlerts).toEqual([]);

    await expect(
      handleListQueuedAlerts(outbox, {
        cookieHeader: cookieFor("client_viewer"),
        sessionSecret: SECRET,
        nowSeconds: NOW_SECONDS + 60,
      }),
    ).resolves.toMatchObject({ status: 403 });
  });
});

describe("sweep panel parsing", () => {
  const alert = {
    id: "ntf-escalation-lead-1",
    leadId: "lead-1",
    kind: "escalation_alert",
    recipient: "Practice Manager",
    subject: "Response deadline breached: Bright Dental",
    status: "queued",
    createdAt: NOW_MS,
  };

  it("parses a valid sweep run and queued alert list", () => {
    const summary = parseSweepRun({
      ok: true,
      sweep: { scanned: 3, alerted: 1, escalated: 1 },
      queuedAlerts: [alert],
    });
    expect(summary).toMatchObject({ scanned: 3, alerted: 1, escalated: 1 });
    expect(summary?.queuedAlerts).toHaveLength(1);
    expect(parseQueuedAlertsBody({ ok: true, queuedAlerts: [alert] })).toHaveLength(1);
    expect(sweepSummaryMessage(summary as NonNullable<typeof summary>)).toContain(
      "stay queued until a provider is connected",
    );
  });

  it("rejects malformed payloads instead of rendering fake alerts", () => {
    expect(parseSweepRun(null)).toBeNull();
    expect(parseSweepRun({ ok: true, sweep: { scanned: -1, alerted: 0, escalated: 0 }, queuedAlerts: [] })).toBeNull();
    expect(
      parseSweepRun({
        ok: true,
        sweep: { scanned: 1, alerted: 0, escalated: 1 },
        queuedAlerts: [{ ...alert, status: "delivered" }],
      }),
    ).toBeNull();
    expect(parseQueuedAlertsBody({ ok: true, queuedAlerts: [{ ...alert, createdAt: "now" }] })).toBeNull();
    expect(parseQueuedAlertsBody({ ok: false, queuedAlerts: [] })).toBeNull();
  });

  it("keeps status and error copy honest", () => {
    expect(queuedAlertStatusLabel("queued")).toBe("Queued, not sent yet");
    expect(sweepErrorMessage(403, "permission_denied")).toContain("cannot run");
    expect(sweepErrorMessage(429, "rate_limited")).toContain("Wait a minute");
    expect(sweepErrorMessage(0, null)).toContain("could not run");
  });
});
