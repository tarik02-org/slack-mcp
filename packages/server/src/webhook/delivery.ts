/** The webhook delivery state machine: what one attempt's outcome does to a delivery and its webhook. */
import * as Match from "effect/Match";
import * as Schema from "effect/Schema";

export const DeliveryStatus = Schema.Literals(["Pending", "Succeeded", "Dead"]);
export type DeliveryStatus = typeof DeliveryStatus.Type;

export interface DeliveryState {
  readonly status: DeliveryStatus;
  /** Attempts made so far. */
  readonly attempts: number;
  /** Epoch millis of the next attempt; `null` once the delivery is final. */
  readonly nextAttemptAt: number | null;
}

export interface WebhookHealth {
  readonly active: boolean;
  readonly consecutiveFailures: number;
}

/** What happened when the server tried to deliver once. */
export type Outcome =
  | { readonly _tag: "Delivered"; readonly status: number }
  | { readonly _tag: "Rejected"; readonly status: number }
  | { readonly _tag: "Unreachable" }
  /** The egress policy refused the target: retrying cannot help. */
  | { readonly _tag: "Blocked" };

export interface Policy {
  readonly maxAttempts: number;
  readonly initialDelayMillis: number;
  readonly maxDelayMillis: number;
  /** Consecutive failed attempts after which the webhook is deactivated. */
  readonly deactivateAfter: number;
}

export const initialDelivery = (now: number): DeliveryState => ({ status: "Pending", attempts: 0, nextAttemptAt: now });

/** Standard Webhooks: a 410 asks the sender to stop for good. */
const gone = (outcome: Outcome) => outcome._tag === "Rejected" && outcome.status === 410;

const backoff = (attempts: number, policy: Policy) =>
  Math.min(policy.initialDelayMillis * 2 ** Math.max(0, attempts - 1), policy.maxDelayMillis);

export interface Transition {
  readonly delivery: DeliveryState;
  readonly webhook: WebhookHealth;
}

/** The delivery and webhook after an attempt that ended with `outcome` at `now`. */
export const afterAttempt = (
  delivery: DeliveryState,
  webhook: WebhookHealth,
  outcome: Outcome,
  policy: Policy,
  now: number,
): Transition => {
  const attempts = delivery.attempts + 1;
  return Match.value(outcome).pipe(
    Match.tagsExhaustive({
      Delivered: () => ({
        delivery: { status: "Succeeded" as const, attempts, nextAttemptAt: null },
        webhook: { active: webhook.active, consecutiveFailures: 0 },
      }),
      Rejected: () => failed(attempts, webhook, outcome, policy, now),
      Unreachable: () => failed(attempts, webhook, outcome, policy, now),
      Blocked: () => failed(attempts, webhook, outcome, policy, now),
    }),
  );
};

const failed = (
  attempts: number,
  webhook: WebhookHealth,
  outcome: Outcome,
  policy: Policy,
  now: number,
): Transition => {
  const consecutiveFailures = webhook.consecutiveFailures + 1;
  const active = webhook.active && !gone(outcome) && consecutiveFailures < policy.deactivateAfter;
  const final = !active || outcome._tag === "Blocked" || attempts >= policy.maxAttempts;
  return {
    delivery: final
      ? { status: "Dead", attempts, nextAttemptAt: null }
      : { status: "Pending", attempts, nextAttemptAt: now + backoff(attempts, policy) },
    webhook: { active, consecutiveFailures },
  };
};

/** Whether a 2xx answer counts: anything else is a failed attempt. */
export const outcomeOfStatus = (status: number): Outcome =>
  status >= 200 && status < 300 ? { _tag: "Delivered", status } : { _tag: "Rejected", status };
