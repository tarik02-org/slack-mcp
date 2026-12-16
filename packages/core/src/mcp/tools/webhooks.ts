/** Webhook management. Webhooks belong to the Slack identity, in every mode. */
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { CurrentPrincipal, ownerKey } from "../../auth/principal.ts";
import { Delivery, DeliveryAttempt, Webhook } from "../../webhook/schema.ts";
import { Webhooks } from "../../webhook/Webhooks.ts";
import { failWithLog, notFound, serverFailures, ToolFailure } from "./failure.ts";

const dependencies = [CurrentPrincipal];
const WebhookId = Schema.Struct({ webhook_id: Schema.String });
const SecretClaim = Schema.Struct({
  secret_claim_url: Schema.String.annotate({
    description: "Open once, within 15 minutes, to see the signing secret. It is never shown anywhere else.",
  }),
  claim_expires_at: Schema.String,
});

export const WebhooksCreate = Tool.make("webhooks_create", {
  description:
    "Register an https endpoint for subscription events. Signs with Standard Webhooks (webhook-id, webhook-timestamp, webhook-signature) by default, or GitHub-style X-Hub-Signature-256. Returns a one-time link to the signing secret; give it to the user, do not open it. Webhooks belong to your Slack identity and outlive this session, but in bring-your-own-token mode the server holds no credentials: events reach a webhook only while some session of yours with an app token is connected. Always-on delivery needs hosted sign-in.",
  parameters: Schema.Struct({
    url: Schema.String,
    format: Schema.optionalKey(Schema.Literals(["standard_webhooks", "github"])),
  }),
  success: Schema.Struct({ webhook: Webhook, ...SecretClaim.fields, delivery: Schema.String }),
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, false);

export const WebhooksList = Tool.make("webhooks_list", {
  description: "Your webhooks, with their health.",
  success: Schema.Struct({ webhooks: Schema.Array(Webhook) }),
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, true);

export const WebhooksDelete = Tool.make("webhooks_delete", {
  description: "Delete a webhook and its delivery log.",
  parameters: WebhookId,
  failure: ToolFailure,
  dependencies,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true);

export const WebhooksTest = Tool.make("webhooks_test", {
  description: "Queue a `webhook.test` delivery; check webhooks_deliveries for the result.",
  parameters: WebhookId,
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, false);

export const WebhooksDeliveries = Tool.make("webhooks_deliveries", {
  description: "Recent deliveries of a webhook, newest first, with every attempt's outcome.",
  parameters: Schema.Struct({
    webhook_id: Schema.String,
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
  }),
  success: Schema.Struct({
    deliveries: Schema.Array(Schema.Struct({ delivery: Delivery, attempts: Schema.Array(DeliveryAttempt) })),
  }),
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, true);

export const WebhooksRotateSecret = Tool.make("webhooks_rotate_secret", {
  description: "Replace a webhook's signing secret; returns a one-time link to the new one.",
  parameters: WebhookId,
  success: SecretClaim,
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, false);

export const WebhookTools = Toolkit.make(
  WebhooksCreate,
  WebhooksList,
  WebhooksDelete,
  WebhooksTest,
  WebhooksDeliveries,
  WebhooksRotateSecret,
);

export const WebhookToolsLive = WebhookTools.toLayer(
  Effect.gen(function* () {
    const webhooks = yield* Webhooks;

    return WebhookTools.of({
      webhooks_create: Effect.fn("Tools.webhooks_create")(function* (params) {
        const principal = yield* CurrentPrincipal;
        const created = yield* webhooks
          .create(ownerKey(principal), {
            url: params.url,
            format: params.format === "github" ? "GitHub" : "StandardWebhooks",
          })
          .pipe(
            Effect.catchTag("WebhookRejected", (error) => {
              const failure = new ToolFailure({ message: error.message, code: error.reason });
              // An unreachable target is worth a log line with its network cause; the rest are the caller's to fix.
              return error.reason === "Unreachable" ? failWithLog(failure)(error) : Effect.fail(failure);
            }),
          );
        return {
          webhook: created.webhook,
          secret_claim_url: created.secret.claimUrl,
          claim_expires_at: created.secret.expiresAt,
          delivery:
            principal._tag === "Passthrough"
              ? "Events reach this webhook while a session of yours with an app token is connected; hosted sign-in delivers always."
              : "Events reach this webhook whenever they happen.",
        };
      }, serverFailures),

      webhooks_list: Effect.fn("Tools.webhooks_list")(function* () {
        return { webhooks: yield* webhooks.list(ownerKey(yield* CurrentPrincipal)) };
      }, serverFailures),

      webhooks_delete: Effect.fn("Tools.webhooks_delete")(function* (params) {
        yield* webhooks
          .remove(ownerKey(yield* CurrentPrincipal), params.webhook_id)
          .pipe(Effect.catchTag("WebhookNotFound", notFound));
      }, serverFailures),

      webhooks_test: Effect.fn("Tools.webhooks_test")(function* (params) {
        yield* webhooks
          .test(ownerKey(yield* CurrentPrincipal), params.webhook_id)
          .pipe(Effect.catchTag("WebhookNotFound", notFound));
      }, serverFailures),

      webhooks_deliveries: Effect.fn("Tools.webhooks_deliveries")(function* (params) {
        const deliveries = yield* webhooks
          .deliveries(ownerKey(yield* CurrentPrincipal), params.webhook_id, params.limit ?? 20)
          .pipe(Effect.catchTag("WebhookNotFound", notFound));
        return { deliveries: deliveries.map(({ delivery, log }) => ({ delivery, attempts: log })) };
      }, serverFailures),

      webhooks_rotate_secret: Effect.fn("Tools.webhooks_rotate_secret")(function* (params) {
        const claim = yield* webhooks
          .rotateSecret(ownerKey(yield* CurrentPrincipal), params.webhook_id)
          .pipe(Effect.catchTag("WebhookNotFound", notFound));
        return { secret_claim_url: claim.claimUrl, claim_expires_at: claim.expiresAt };
      }, serverFailures),
    });
  }),
);
