import { describe, expect, it } from "@effect/vitest";

import { afterAttempt, initialDelivery, outcomeOfStatus } from "./delivery.ts";

const policy = { maxAttempts: 4, initialDelayMillis: 10_000, maxDelayMillis: 25_000, deactivateAfter: 6 };
const healthy = { active: true, consecutiveFailures: 0 };
const now = 1_000_000;

describe("webhook delivery", () => {
  it("succeeds on 2xx and resets the webhook's failure count", () => {
    const next = afterAttempt(
      initialDelivery(now),
      { active: true, consecutiveFailures: 3 },
      outcomeOfStatus(204),
      policy,
      now,
    );
    expect(next).toEqual({
      delivery: { status: "Succeeded", attempts: 1, nextAttemptAt: null },
      webhook: { active: true, consecutiveFailures: 0 },
    });
  });

  it("retries failures with doubling delays, capped", () => {
    const first = afterAttempt(initialDelivery(now), healthy, outcomeOfStatus(500), policy, now);
    expect(first.delivery).toEqual({ status: "Pending", attempts: 1, nextAttemptAt: now + 10_000 });
    const second = afterAttempt(first.delivery, first.webhook, { _tag: "Unreachable" }, policy, now);
    expect(second.delivery.nextAttemptAt).toBe(now + 20_000);
    const third = afterAttempt(second.delivery, second.webhook, outcomeOfStatus(429), policy, now);
    expect(third.delivery.nextAttemptAt).toBe(now + 25_000);
    expect(third.webhook.consecutiveFailures).toBe(3);
  });

  it("gives up after the last attempt", () => {
    const last = { status: "Pending" as const, attempts: 3, nextAttemptAt: now };
    expect(afterAttempt(last, healthy, outcomeOfStatus(502), policy, now).delivery).toEqual({
      status: "Dead",
      attempts: 4,
      nextAttemptAt: null,
    });
  });

  it("does not retry a target the egress policy blocks", () => {
    const next = afterAttempt(initialDelivery(now), healthy, { _tag: "Blocked" }, policy, now);
    expect(next.delivery.status).toBe("Dead");
    expect(next.webhook.active).toBe(true);
  });

  it("deactivates the webhook on 410 Gone", () => {
    const next = afterAttempt(initialDelivery(now), healthy, outcomeOfStatus(410), policy, now);
    expect(next).toEqual({
      delivery: { status: "Dead", attempts: 1, nextAttemptAt: null },
      webhook: { active: false, consecutiveFailures: 1 },
    });
  });

  it("deactivates the webhook after N consecutive failures", () => {
    const next = afterAttempt(
      initialDelivery(now),
      { active: true, consecutiveFailures: 5 },
      outcomeOfStatus(500),
      policy,
      now,
    );
    expect(next.webhook).toEqual({ active: false, consecutiveFailures: 6 });
    expect(next.delivery.status).toBe("Dead");
    const before = afterAttempt(
      initialDelivery(now),
      { active: true, consecutiveFailures: 4 },
      outcomeOfStatus(500),
      policy,
      now,
    );
    expect(before.webhook.active).toBe(true);
  });
});
