import { describe, expect, it } from "vitest";
import { parseSweepSchedule, sweepScheduleMessage } from "../src/domain/sweep-panel";
import type { Lead } from "../src/domain/types";
import { InMemoryLeadRepository, type LeadRepository } from "../src/server/lead-repository";
import { InMemoryNotificationOutbox } from "../src/server/notifications";
import { createSessionToken, SESSION_COOKIE_NAME } from "../src/server/session";
import { handleSweepScheduleStatus } from "../src/server/sweep-api";
import {
  parseSweepScheduleConfig,
  SweepScheduler,
} from "../src/server/sweep-scheduler";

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

function schedulerFor(
  repository: LeadRepository,
  outbox: InMemoryNotificationOutbox,
  raw: string | undefined = "60",
) {
  return new SweepScheduler(repository, outbox, parseSweepScheduleConfig(raw), {
    now: () => NOW_MS,
    onError: () => undefined,
  });
}

describe("sweep schedule config", () => {
  it("defaults to every 60 seconds and honours off", () => {
    expect(parseSweepScheduleConfig(undefined)).toEqual({
      enabled: true,
      intervalSeconds: 60,
      configError: null,
    });
    expect(parseSweepScheduleConfig("  ")).toMatchObject({ enabled: true, intervalSeconds: 60 });
    expect(parseSweepScheduleConfig("off")).toEqual({
      enabled: false,
      intervalSeconds: null,
      configError: null,
    });
    expect(parseSweepScheduleConfig("0")).toMatchObject({ enabled: false });
    expect(parseSweepScheduleConfig("30")).toEqual({
      enabled: true,
      intervalSeconds: 30,
      configError: null,
    });
  });

  it("disables with a reported error on invalid values instead of guessing", () => {
    for (const raw of ["5", "3601", "soon", "1.5", "-30", "60s"]) {
      const config = parseSweepScheduleConfig(raw);
      expect(config.enabled).toBe(false);
      expect(config.intervalSeconds).toBe(null);
      expect(config.configError).toContain("LEAD_RECOVERY_SWEEP_INTERVAL_SECONDS");
    }
  });
});

describe("automatic escalation sweep runner", () => {
  it("sweeps every agency with stored leads and keeps run counts per agency", async () => {
    const repository = new InMemoryLeadRepository();
    const outbox = new InMemoryNotificationOutbox();
    await repository.create(makeLead({}), "key-1");
    await repository.create(makeLead({ id: "lead-2", agencyId: "agency-b" }), "key-2");
    await repository.create(
      makeLead({ id: "lead-3", agencyId: "agency-b", status: "booked" }),
      "key-3",
    );
    const scheduler = schedulerFor(repository, outbox);

    const result = await scheduler.runOnce();
    expect(result).toEqual({
      skipped: false,
      agencies: 2,
      scanned: 3,
      alerted: 0,
      escalated: 2,
      failedAgencies: 0,
    });
    expect(scheduler.statusForAgency("agency-a").lastAgencyRun).toMatchObject({
      scanned: 1,
      escalated: 1,
      failed: false,
    });
    expect(scheduler.statusForAgency("agency-b").lastAgencyRun).toMatchObject({
      scanned: 2,
      escalated: 1,
      failed: false,
    });
    // An agency with no run sees no counts from anyone else.
    expect(scheduler.statusForAgency("agency-c").lastAgencyRun).toBe(null);
    await expect(outbox.list("agency-a")).resolves.toHaveLength(1);
    await expect(outbox.list("agency-b")).resolves.toHaveLength(1);

    // A second pass is idempotent, like the manual sweep.
    const second = await scheduler.runOnce();
    expect(second).toMatchObject({ skipped: false, escalated: 0, alerted: 0 });
    await expect(outbox.list("agency-a")).resolves.toHaveLength(1);
  });

  it("skips a run that overlaps one still in progress", async () => {
    const inner = new InMemoryLeadRepository();
    await inner.create(makeLead({}), "key-1");
    const gate: { release: (() => void) | null } = { release: null };
    const blocking: LeadRepository = {
      findByIdempotencyKey: (agencyId, key) => inner.findByIdempotencyKey(agencyId, key),
      create: (lead, key) => inner.create(lead, key),
      getById: (agencyId, leadId) => inner.getById(agencyId, leadId),
      update: (agencyId, lead) => inner.update(agencyId, lead),
      listAgencyIds: () => inner.listAgencyIds(),
      list: async (agencyId) => {
        await new Promise<void>((resolve) => {
          gate.release = resolve;
        });
        return inner.list(agencyId);
      },
    };
    const scheduler = schedulerFor(blocking, new InMemoryNotificationOutbox());
    const first = scheduler.runOnce();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await expect(scheduler.runOnce()).resolves.toMatchObject({ skipped: true });
    gate.release?.();
    await expect(first).resolves.toMatchObject({ skipped: false, escalated: 1 });
  });

  it("records one agency failure without stopping the others", async () => {
    const inner = new InMemoryLeadRepository();
    await inner.create(makeLead({}), "key-1");
    await inner.create(makeLead({ id: "lead-2", agencyId: "agency-b" }), "key-2");
    const failing: LeadRepository = {
      findByIdempotencyKey: (agencyId, key) => inner.findByIdempotencyKey(agencyId, key),
      create: (lead, key) => inner.create(lead, key),
      getById: (agencyId, leadId) => inner.getById(agencyId, leadId),
      update: (agencyId, lead) => inner.update(agencyId, lead),
      listAgencyIds: () => inner.listAgencyIds(),
      list: async (agencyId) => {
        if (agencyId === "agency-a") throw new Error("store unavailable");
        return inner.list(agencyId);
      },
    };
    const scheduler = schedulerFor(failing, new InMemoryNotificationOutbox());
    const result = await scheduler.runOnce();
    expect(result).toMatchObject({ agencies: 2, failedAgencies: 1, escalated: 1 });
    expect(scheduler.statusForAgency("agency-a").lastAgencyRun).toMatchObject({
      failed: true,
      scanned: 0,
    });
    expect(scheduler.statusForAgency("agency-b").lastAgencyRun).toMatchObject({
      failed: false,
      escalated: 1,
    });
  });

  it("starts the timer once, reports the next run, and stops cleanly", () => {
    const callbacks: Array<() => void> = [];
    const cleared: unknown[] = [];
    const scheduler = new SweepScheduler(
      new InMemoryLeadRepository(),
      new InMemoryNotificationOutbox(),
      parseSweepScheduleConfig("30"),
      {
        now: () => NOW_MS,
        setIntervalFn: (callback) => {
          callbacks.push(callback);
          return callbacks.length;
        },
        clearIntervalFn: (handle) => {
          cleared.push(handle);
        },
      },
    );
    expect(scheduler.start()).toBe(true);
    expect(scheduler.start()).toBe(false);
    expect(callbacks).toHaveLength(1);
    const status = scheduler.statusForAgency("agency-a");
    expect(status).toMatchObject({
      enabled: true,
      intervalSeconds: 30,
      startedAt: NOW_MS,
      nextRunAt: NOW_MS + 30_000,
      lastAgencyRun: null,
    });
    scheduler.stop();
    expect(cleared).toEqual([1]);
    expect(scheduler.statusForAgency("agency-a").nextRunAt).toBe(null);
  });

  it("never starts a timer when disabled or misconfigured", () => {
    for (const raw of ["off", "soon"]) {
      const scheduler = schedulerFor(
        new InMemoryLeadRepository(),
        new InMemoryNotificationOutbox(),
        raw,
      );
      expect(scheduler.start()).toBe(false);
      expect(scheduler.isStarted).toBe(false);
    }
  });
});

describe("sweep schedule status API and panel parsing", () => {
  it("requires jobs:run and returns only the session agency run", async () => {
    const repository = new InMemoryLeadRepository();
    const outbox = new InMemoryNotificationOutbox();
    await repository.create(makeLead({}), "key-1");
    await repository.create(makeLead({ id: "lead-2", agencyId: "agency-b" }), "key-2");
    const scheduler = schedulerFor(repository, outbox);
    await scheduler.runOnce();
    const statusForAgency = (agencyId: string) => scheduler.statusForAgency(agencyId);

    const ok = handleSweepScheduleStatus(statusForAgency, {
      cookieHeader: cookieFor("operator"),
      sessionSecret: SECRET,
      nowSeconds: NOW_SECONDS + 60,
    });
    expect(ok.status).toBe(200);
    if (!ok.body.ok) throw new Error("expected ok");
    expect(ok.body.schedule.lastAgencyRun).toMatchObject({ scanned: 1, escalated: 1 });
    expect(JSON.stringify(ok.body)).not.toContain("agency-b");

    expect(
      handleSweepScheduleStatus(statusForAgency, {
        cookieHeader: null,
        sessionSecret: SECRET,
        nowSeconds: NOW_SECONDS + 60,
      }).status,
    ).toBe(401);
    expect(
      handleSweepScheduleStatus(statusForAgency, {
        cookieHeader: cookieFor("client_viewer"),
        sessionSecret: SECRET,
        nowSeconds: NOW_SECONDS + 60,
      }).status,
    ).toBe(403);
    expect(
      handleSweepScheduleStatus(statusForAgency, {
        cookieHeader: cookieFor("operator"),
        sessionSecret: undefined,
        nowSeconds: NOW_SECONDS + 60,
      }).status,
    ).toBe(503);
  });

  it("parses a valid schedule and rejects malformed payloads", () => {
    const body = {
      ok: true,
      schedule: {
        enabled: true,
        intervalSeconds: 60,
        configError: null,
        running: false,
        startedAt: NOW_MS,
        nextRunAt: NOW_MS + 60_000,
        lastAgencyRun: {
          startedAt: NOW_MS,
          finishedAt: NOW_MS + 5,
          scanned: 2,
          alerted: 1,
          escalated: 1,
          failed: false,
        },
      },
    };
    const parsed = parseSweepSchedule(body);
    expect(parsed).not.toBe(null);
    if (parsed === null) throw new Error("expected parsed");
    expect(sweepScheduleMessage(parsed)).toContain("every 60 seconds");
    expect(sweepScheduleMessage(parsed)).toContain("scanned 2 leads, alerted 1, escalated 1");

    expect(parseSweepSchedule({ ok: true, schedule: { ...body.schedule, intervalSeconds: 5 } })).toBe(null);
    expect(parseSweepSchedule({ ok: true, schedule: { ...body.schedule, enabled: false } })).toBe(null);
    expect(
      parseSweepSchedule({
        ok: true,
        schedule: {
          ...body.schedule,
          lastAgencyRun: { ...body.schedule.lastAgencyRun, finishedAt: NOW_MS - 1 },
        },
      }),
    ).toBe(null);
    expect(parseSweepSchedule({ ok: false })).toBe(null);
  });

  it("writes honest copy for off, misconfigured and not yet run states", () => {
    const base = {
      running: false,
      startedAt: null,
      nextRunAt: null,
      lastAgencyRun: null,
    };
    expect(
      sweepScheduleMessage({ ...base, enabled: false, intervalSeconds: null, configError: null }),
    ).toContain("Automatic timer check is off");
    expect(
      sweepScheduleMessage({
        ...base,
        enabled: false,
        intervalSeconds: null,
        configError: "Bad interval.",
      }),
    ).toContain("Bad interval.");
    expect(
      sweepScheduleMessage({ ...base, enabled: true, intervalSeconds: 60, configError: null }),
    ).toContain("No automatic run for your agency yet");
  });
});
