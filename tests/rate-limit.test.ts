import { describe, expect, it } from "vitest";
import { InMemoryLeadRepository } from "../src/server/lead-repository";
import { FixedWindowRateLimiter } from "../src/server/rate-limit";
import { handleLeadWebhook } from "../src/server/webhook-service";

describe("webhook rate limiting", () => {
  it("allows requests inside the limit and blocks after it", () => {
    const limiter = new FixedWindowRateLimiter(2, 60_000);
    expect(limiter.check("client-a", 1_000)).toEqual({ allowed: true, retryAfterSeconds: 0 });
    expect(limiter.check("client-a", 2_000)).toEqual({ allowed: true, retryAfterSeconds: 0 });
    expect(limiter.check("client-a", 3_000)).toEqual({ allowed: false, retryAfterSeconds: 58 });
    expect(limiter.check("client-b", 3_000).allowed).toBe(true);
    expect(limiter.check("client-a", 61_000).allowed).toBe(true);
  });

  it("returns a structured 429 from the webhook service", async () => {
    const repository = new InMemoryLeadRepository();
    const limiter = new FixedWindowRateLimiter(1, 60_000);
    const payload = {
      clientName: "Bright Dental",
      leadName: "Emma W.",
      enquiry: "Teeth whitening",
      source: "website_form",
      owner: "Sara Khan",
      escalationTarget: "Practice Manager",
    } as const;

    const first = await handleLeadWebhook(repository, {
      body: payload,
      apiKey: null,
      idempotencyKey: "rate-1",
      rateLimiter: limiter,
      rateLimitKey: "203.0.113.10",
      now: 1_000,
    });
    const second = await handleLeadWebhook(repository, {
      body: payload,
      apiKey: null,
      idempotencyKey: "rate-2",
      rateLimiter: limiter,
      rateLimitKey: "203.0.113.10",
      now: 2_000,
    });

    expect(first.status).toBe(201);
    expect(second.status).toBe(429);
    expect(second.body).toMatchObject({
      ok: false,
      error: { code: "rate_limited", details: { retryAfterSeconds: 59 } },
    });
  });
});
