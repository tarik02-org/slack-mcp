import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import type * as Schema from "effect/Schema";

import type { EncryptionUnavailable } from "../crypto/SecretBox.ts";
import type { StorageError } from "../storage/error.ts";
import type { ClaimInvalid, WebhookNotFound, WebhookRejected } from "./error.ts";
import type { Delivery, DeliveryAttempt, Webhook, WebhookFormat } from "./schema.ts";

export interface SecretClaim {
  /** Opens once and shows the secret; never put the secret itself into a tool result. */
  readonly claimUrl: string;
  readonly expiresAt: string;
}

export interface WebhookEvent {
  /** Idempotency key: one delivery per webhook and id; Standard Webhooks' `webhook-id`. */
  readonly id: string;
  /** `slack.message`, `subscription.ended`, `webhook.test`. */
  readonly type: string;
  readonly data: Schema.Json;
}

/** The webhook registry: create, inspect, publish to, and claim secrets of webhooks. */
export class Webhooks extends Context.Service<
  Webhooks,
  {
    /** Signs with `secret` when given, else with a generated one, which alone has a claim. */
    readonly create: (
      owner: string,
      request: {
        readonly url: string;
        readonly format: WebhookFormat;
        readonly secret: Option.Option<Redacted.Redacted>;
      },
    ) => Effect.Effect<
      { readonly webhook: Webhook; readonly claim: Option.Option<SecretClaim> },
      WebhookRejected | StorageError | EncryptionUnavailable
    >;
    readonly list: (owner: string) => Effect.Effect<ReadonlyArray<Webhook>, StorageError>;
    readonly get: (owner: string, id: string) => Effect.Effect<Webhook, WebhookNotFound | StorageError>;
    readonly remove: (owner: string, id: string) => Effect.Effect<void, WebhookNotFound | StorageError>;
    readonly removeOwnedBy: (owner: string) => Effect.Effect<void, StorageError>;
    /** Replaces the secret as `create` sets it; earlier claims stop working. */
    readonly rotateSecret: (
      owner: string,
      id: string,
      secret: Option.Option<Redacted.Redacted>,
    ) => Effect.Effect<
      Option.Option<SecretClaim>,
      WebhookNotFound | WebhookRejected | StorageError | EncryptionUnavailable
    >;
    readonly test: (owner: string, id: string) => Effect.Effect<void, WebhookNotFound | StorageError>;
    readonly deliveries: (
      owner: string,
      id: string,
      limit: number,
    ) => Effect.Effect<
      ReadonlyArray<{ readonly delivery: Delivery; readonly log: ReadonlyArray<DeliveryAttempt> }>,
      WebhookNotFound | StorageError
    >;
    /** Queues `event` for the webhook; inactive webhooks and repeated ids are skipped. */
    readonly publish: (webhookId: string, event: WebhookEvent) => Effect.Effect<void, StorageError>;
    /** Shows a secret once, through its claim link's nonce. */
    readonly claim: (id: string, nonce: string) => Effect.Effect<Redacted.Redacted, ClaimInvalid | StorageError>;
  }
>()("@slack-mcp/server/Webhooks") {}
