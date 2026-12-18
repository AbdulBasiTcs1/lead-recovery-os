import { describe, expect, it } from "vitest";
import { InMemoryLeadRepository } from "../src/server/lead-repository";
import { handleLeadWebhook } from "../src/server/webhook-service";

const validPayload = {
  clientName: "Bright Dental",
  leadName: "Emma W.",
  enquiry: "Teeth whitening",
  source: "website_form",
  owner: "Sara Khan",
  escalationTarget: "Practice Manager",
  slaMinutes: 5,
} as const;

describe("lead webhook intake", () => {
  it("creates a lead with a response deadline", async () => {
    const repository = new InMemoryLeadRepository();
    const result = await handleLeadWebhook(repository, {
      body: validPayload,
      apiKey: null,
      idempotencyKey: "lead-123",
      now: 1_000_000,
      createId: () => "created-lead",
    });

    expect(result.status).toBe(201);
    expect(result.body).toMatchObject({
      ok: true,
      duplicate: false,
      lead: {
        id: "created-lead",
        clientName: "Bright Dental",
        status: "awaiting_response",
        receivedAt: 1_000_000,
        deadlineAt: 1_300_000,
      },
    });
    await expect(repository.list("demo-agency")).resolves.toHaveLength(1);
  });

  it("returns the original lead for a duplicate idempotency key", async () => {
    const repository = new InMemoryLeadRepository();
    const first = await handleLeadWebhook(repository, {
      body: validPayload,
      apiKey: null,
      idempotencyKey: "same-key",
      now: 1_000_000,
      createId: () => "first-lead",
    });
    const second = await handleLeadWebhook(repository, {
      body: { ...validPayload, leadName: "Changed Name" },
      apiKey: null,
      idempotencyKey: "same-key",
      now: 2_000_000,
      createId: () => "second-lead",
    });

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ ok: true, duplicate: true, lead: { id: "first-lead" } });
    await expect(repository.list("demo-agency")).resolves.toHaveLength(1);
  });

  it("rejects invalid payloads with structured errors", async () => {
    const repository = new InMemoryLeadRepository();
    const result = await handleLeadWebhook(repository, {
      body: { clientName: "", source: "unknown", extra: true },
      apiKey: null,
      idempotencyKey: "invalid",
    });

    expect(result.status).toBe(400);
    expect(result.body).toMatchObject({
      ok: false,
      error: { code: "invalid_payload" },
    });
    await expect(repository.list("demo-agency")).resolves.toHaveLength(0);
  });

  it("requires the configured API key without exposing it", async () => {
    const repository = new InMemoryLeadRepository();
    const unauthorized = await handleLeadWebhook(repository, {
      body: validPayload,
      apiKey: "wrong-key",
      idempotencyKey: "secure-lead",
      configuredApiKey: "configured-test-key",
    });
    const authorized = await handleLeadWebhook(repository, {
      body: validPayload,
      apiKey: "configured-test-key",
      idempotencyKey: "secure-lead",
      configuredApiKey: "configured-test-key",
      createId: () => "secure-created",
    });

    expect(unauthorized.status).toBe(401);
    expect(JSON.stringify(unauthorized.body)).not.toContain("configured-test-key");
    expect(authorized.status).toBe(201);
  });
});
