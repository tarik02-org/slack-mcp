/** Webhook management. Webhooks belong to the Slack identity, in every mode. */
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { CurrentPrincipal, ownerKey } from "../../auth/principal.ts";
import { Delivery, DeliveryAttempt, Webhook } from "../../webhook/schema.ts";
import { Webhooks } from "../../webhook/Webhooks.ts";
import type { SecretClaim } from "../../webhook/Webhooks.ts";
import type { WebhookRejected } from "../../webhook/error.ts";
import { failWithLog, notFound, serverFailures, ToolFailure } from "./failure.ts";

const dependencies = [CurrentPrincipal];
const WebhookId = Schema.Struct({ webhook_id: Schema.String });
const ProvidedSecret = Schema.RedactedFromValue(
  Schema.String.annotate({
    description:
      "Your own signing secret, for a receiver that already has one: `whsec_<base64>` for standard_webhooks, any non-empty text for github. Omit it to have one generated. It is stored encrypted and never returned.",
  }),
);
const ClaimResult = Schema.Struct({
  secret_claim_url: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Open once, within 15 minutes, to see the generated signing secret. It is never shown anywhere else. Absent when you provided the secret.",
    }),
  ),
  claim_expires_at: Schema.optionalKey(Schema.String),
});

const claimResult = Option.match({
  onNone: (): typeof ClaimResult.Type => ({}),
  onSome: (claim: SecretClaim): typeof ClaimResult.Type => ({
    secret_claim_url: claim.claimUrl,
    claim_expires_at: claim.expiresAt,
  }),
});

const rejected = (error: WebhookRejected) => {
  const failure = new ToolFailure({ message: error.message, code: error.reason });
  // An unreachable target is worth a log line with its network cause; the rest are the caller's to fix.
  return error.reason === "Unreachable" ? failWithLog(failure)(error) : Effect.fail(failure);
};

export const WebhooksCreate = Tool.make("webhooks_create", {
  description:
    "Register an https endpoint for subscription events. Signs with Standard Webhooks (webhook-id, webhook-timestamp, webhook-signature) by default, or GitHub-style X-Hub-Signature-256. Pass `secret` to sign with one the receiver already has; otherwise one is generated and the result has a one-time link to it: give it to the user, do not open it. Webhooks belong to your Slack identity and outlive this session, but in bring-your-own-token mode the server holds no credentials: events reach a webhook only while some session of yours with an app token is connected. Always-on delivery needs hosted sign-in.",
  parameters: Schema.Struct({
    url: Schema.String,
    format: Schema.optionalKey(Schema.Literals(["standard_webhooks", "github"])),
    secret: Schema.optionalKey(ProvidedSecret),
  }),
  success: Schema.Struct({ webhook: Webhook, ...ClaimResult.fields, delivery: Schema.String }),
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
  description:
    "Replace a webhook's signing secret with the `secret` you pass, or with a generated one, returning a one-time link to it. Links to the previous secret stop working.",
  parameters: Schema.Struct({ ...WebhookId.fields, secret: Schema.optionalKey(ProvidedSecret) }),
  success: ClaimResult,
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
            secret: Option.fromUndefinedOr(params.secret),
          })
          .pipe(Effect.catchTag("WebhookRejected", rejected));
        return {
          webhook: created.webhook,
          ...claimResult(created.claim),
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
          .rotateSecret(ownerKey(yield* CurrentPrincipal), params.webhook_id, Option.fromUndefinedOr(params.secret))
          .pipe(Effect.catchTags({ WebhookNotFound: notFound, WebhookRejected: rejected }));
        return claimResult(claim);
      }, serverFailures),
    });
  }),
);
