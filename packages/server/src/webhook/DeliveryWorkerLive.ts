/** Delivers queued webhook events: signs, posts through the egress client, records the attempt. */
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";

import { ServerConfig } from "../config/ServerConfig.ts";
import { SecretBox } from "../crypto/SecretBox.ts";
import { githubSignature, standardWebhookSignature } from "../signing/hmac.ts";
import { WebhookStore } from "../storage/WebhookStore.ts";
import type { DueDelivery } from "../storage/WebhookStore.ts";
import { afterAttempt, outcomeOfStatus } from "./delivery.ts";
import type { Outcome, Policy } from "./delivery.ts";
import { EgressClient } from "./EgressClient.ts";
import type { Webhook } from "./schema.ts";
import { secretContext } from "./WebhooksLive.ts";

const batch = 20;

/** The headers of one signed delivery, by the webhook's format. */
const signedHeaders = Effect.fn("DeliveryWorker.signedHeaders")(function* (
  webhook: Webhook,
  secret: Redacted.Redacted,
  due: DueDelivery,
  nowSeconds: number,
) {
  const common = { "content-type": "application/json", "user-agent": "slack-mcp-webhooks" };
  if (webhook.format === "GitHub") {
    return {
      ...common,
      "x-hub-signature-256": yield* githubSignature(secret, due.payload),
      "x-github-event": due.delivery.eventType,
      "x-github-delivery": due.delivery.id,
    };
  }
  return {
    ...common,
    "webhook-id": due.delivery.eventId,
    "webhook-timestamp": `${nowSeconds}`,
    "webhook-signature": yield* standardWebhookSignature(secret, due.delivery.eventId, nowSeconds, due.payload),
  };
});

export const DeliveryWorkerLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    const store = yield* WebhookStore;
    const box = yield* SecretBox;
    const egress = yield* EgressClient;
    const policy: Policy = {
      maxAttempts: config.webhooks.retry.maxAttempts,
      initialDelayMillis: config.webhooks.retry.initialDelaySeconds * 1000,
      maxDelayMillis: Duration.toMillis(Duration.hours(1)),
      deactivateAfter: config.webhooks.retry.deactivateAfter,
    };

    const attempt = Effect.fn("DeliveryWorker.attempt")(function* (due: DueDelivery) {
      const stored = yield* store.find(due.delivery.webhookId);
      if (Option.isNone(stored)) {
        return;
      }
      const { webhook, sealedSecret } = stored.value;
      const started = yield* Clock.currentTimeMillis;
      const outcome: Outcome = yield* box.open(sealedSecret, secretContext(webhook.id)).pipe(
        Effect.flatMap((secret) => signedHeaders(webhook, secret, due, Math.floor(started / 1000))),
        Effect.flatMap((headers) => egress.post(webhook.url, headers, due.payload)),
        Effect.map(outcomeOfStatus),
        Effect.catchTags({
          EgressUnreachable: () => Effect.succeed<Outcome>({ _tag: "Unreachable" }),
          EgressBlocked: () => Effect.succeed<Outcome>({ _tag: "Blocked" }),
          // A secret this server cannot open will not open on a retry either.
          SecretUnreadable: () => Effect.succeed<Outcome>({ _tag: "Blocked" }),
          EncryptionUnavailable: () => Effect.succeed<Outcome>({ _tag: "Blocked" }),
          SecretMalformed: () => Effect.succeed<Outcome>({ _tag: "Blocked" }),
        }),
      );
      const now = yield* Clock.currentTimeMillis;
      const next = afterAttempt(
        due.delivery,
        { active: webhook.active, consecutiveFailures: webhook.consecutiveFailures },
        outcome,
        policy,
        now,
      );
      yield* store.recordAttempt(
        due.delivery,
        {
          attempt: next.delivery.attempts,
          at: started,
          outcome: outcome._tag,
          status: outcome._tag === "Delivered" || outcome._tag === "Rejected" ? outcome.status : null,
          durationMillis: now - started,
        },
        next.delivery,
        next.webhook,
      );
      if (next.webhook.active !== webhook.active) {
        yield* Effect.logWarning("webhook deactivated").pipe(Effect.annotateLogs({ webhook: webhook.id }));
      }
    });

    const tick = Effect.gen(function* () {
      const due = yield* store.due(yield* Clock.currentTimeMillis, batch);
      yield* Effect.forEach(due, attempt, { concurrency: 4, discard: true });
    }).pipe(
      Effect.catchTag("StorageError", (error) =>
        Effect.logError("webhook delivery failed to read its queue").pipe(
          Effect.annotateLogs({ operation: error.operation }),
        ),
      ),
    );

    yield* tick.pipe(Effect.repeat(Schedule.spaced(Duration.seconds(1))), Effect.forkScoped);
  }),
);
