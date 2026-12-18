export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly retryAfterSeconds: number;
}

interface WindowState {
  count: number;
  resetAt: number;
}

/**
 * Small fixed window limiter for the demo webhook boundary.
 * Production deployment should move this state to shared infrastructure
 * when multiple server instances are running.
 */
export class FixedWindowRateLimiter {
  private readonly windows = new Map<string, WindowState>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error("Rate limit must be a positive integer.");
    }
    if (!Number.isInteger(windowMs) || windowMs < 1000) {
      throw new Error("Rate limit window must be at least 1000ms.");
    }
  }

  check(key: string, now: number = Date.now()): RateLimitDecision {
    if (this.windows.size > 10_000) {
      for (const [windowKey, state] of this.windows) {
        if (now >= state.resetAt) this.windows.delete(windowKey);
      }
    }
    const existing = this.windows.get(key);
    if (!existing || now >= existing.resetAt) {
      this.windows.set(key, { count: 1, resetAt: now + this.windowMs });
      return { allowed: true, retryAfterSeconds: 0 };
    }

    if (existing.count >= this.limit) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
      };
    }

    existing.count += 1;
    return { allowed: true, retryAfterSeconds: 0 };
  }
}
