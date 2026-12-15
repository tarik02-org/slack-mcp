/** Delivers queued webhook events: signs, posts through the egress client, records the attempt. */
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Mac from "effect/crypto/Mac";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";

import { ServerConfig } from "../config/ServerConfig.ts";
import { webhookDeliveries, webhookDuration, webhooksDeactivated } from "../observability/metrics.ts";
import { SecretBox } from "../crypto/SecretBox.ts";
import { githubSignature, standardWebhookSignature } from "../signing/hmac.ts";
import { WebhookStore } from "../storage/WebhookStore.ts";
import type { DueDelivery } from "../storage/WebhookStore.ts";
import { afterAttempt, outcomeOfStatus } from "./delivery.ts";
import type { Outcome, Policy } from "./delivery.ts";
import { DeliveryWorker } from "./DeliveryWorker.ts";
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

export const DeliveryWorkerLive = Layer.effect(
  DeliveryWorker,
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    const store = yield* WebhookStore;
    const box = yield* SecretBox;
    const mac = yield* Mac.Mac;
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
      /** The attempt's outcome after a failure, logged with its cause; the target's trouble is a warning, ours an error. */
      const failed = (error: Cause.YieldableError, outcome: Outcome, ours = false) =>
        (ours ? Effect.logError : Effect.logWarning)("webhook delivery attempt failed", Cause.fail(error)).pipe(
          Effect.annotateLogs({ webhook: webhook.id, delivery: due.delivery.id }),
          Effect.as(outcome),
        );
      const outcome: Outcome = yield* box.open(sealedSecret, secretContext(webhook.id)).pipe(
        Effect.flatMap((secret) => signedHeaders(webhook, secret, due, Math.floor(started / 1000))),
        Effect.flatMap((headers) => egress.post(webhook.url, headers, due.payload)),
        Effect.map(outcomeOfStatus),
        Effect.catchTags({
          EgressUnreachable: (error) => failed(error, { _tag: "Unreachable" }),
          EgressBlocked: (error) => failed(error, { _tag: "Blocked" }),
          // A secret this server cannot open will not open on a retry either.
          SecretUnreadable: (error) => failed(error, { _tag: "Blocked" }, true),
          EncryptionUnavailable: (error) => failed(error, { _tag: "Blocked" }, true),
          SecretMalformed: (error) => failed(error, { _tag: "Blocked" }, true),
          CryptoError: (error) => failed(error, { _tag: "Blocked" }, true),
        }),
      );
      const now = yield* Clock.currentTimeMillis;
      yield* Metric.update(Metric.withAttributes(webhookDeliveries, { outcome: outcome._tag }), 1);
      yield* Metric.update(webhookDuration, (now - started) / 1000);
      yield* Effect.logDebug("webhook delivery attempt").pipe(
        Effect.annotateLogs({
          webhook: webhook.id,
          delivery: due.delivery.id,
          attempt: due.delivery.attempts + 1,
          outcome: outcome._tag,
          status: outcome._tag === "Delivered" || outcome._tag === "Rejected" ? outcome.status : "-",
          durationMs: now - started,
        }),
      );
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
        yield* Metric.update(webhooksDeactivated, 1);
        yield* Effect.logWarning("webhook deactivated").pipe(Effect.annotateLogs({ webhook: webhook.id }));
      }
    });

    const tick = Effect.gen(function* () {
      const due = yield* store.due(yield* Clock.currentTimeMillis, batch);
      yield* Effect.forEach(due, attempt, { concurrency: 4, discard: true });
    }).pipe(
      Effect.catchTag("StorageError", (error) =>
        Effect.logError("webhook delivery failed to read its queue", Cause.fail(error)).pipe(
          Effect.annotateLogs({ operation: error.operation }),
        ),
      ),
    );

    return DeliveryWorker.of({ tick: Effect.provideService(tick, Mac.Mac, mac) });
  }),
);
