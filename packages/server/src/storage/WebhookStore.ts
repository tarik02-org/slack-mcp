import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";

import type { DeliveryState, WebhookHealth } from "../webhook/delivery.ts";
import type { Delivery, DeliveryAttempt, Webhook } from "../webhook/schema.ts";
import type { StorageError } from "./error.ts";

export interface StoredWebhook {
  readonly webhook: Webhook;
  /** `SecretBox`-sealed, bound to `webhook:secret:<id>`. */
  readonly sealedSecret: string;
}

export interface NewDelivery {
  readonly id: string;
  readonly webhookId: string;
  readonly eventId: string;
  readonly eventType: string;
  /** The JSON body, as it will be signed and sent. */
  readonly payload: string;
  readonly createdAt: number;
}

export interface DueDelivery {
  readonly delivery: Delivery;
  readonly payload: string;
}

/** Webhooks, their secret claims, deliveries, and the attempt log. */
export class WebhookStore extends Context.Service<
  WebhookStore,
  {
    readonly insert: (webhook: StoredWebhook) => Effect.Effect<void, StorageError>;
    readonly find: (id: string) => Effect.Effect<Option.Option<StoredWebhook>, StorageError>;
    readonly listByOwner: (owner: string) => Effect.Effect<ReadonlyArray<Webhook>, StorageError>;
    readonly remove: (id: string) => Effect.Effect<void, StorageError>;
    readonly removeByOwner: (owner: string) => Effect.Effect<void, StorageError>;
    /** Removes passthrough (`token:`) webhooks created before `createdBefore` whose owner is not in `keep`. */
    readonly removeIdlePassthrough: (
      keep: ReadonlySet<string>,
      createdBefore: number,
    ) => Effect.Effect<void, StorageError>;
    readonly replaceSecret: (id: string, sealedSecret: string) => Effect.Effect<void, StorageError>;
    /** Stores a claim, dropping earlier ones of the same webhook. */
    readonly putClaim: (webhookId: string, nonceHash: string, expiresAt: number) => Effect.Effect<void, StorageError>;
    /** Removes the claim and answers its webhook, if it existed and had not expired. */
    readonly takeClaim: (nonceHash: string, now: number) => Effect.Effect<Option.Option<string>, StorageError>;
    /** `false` when the webhook already has a delivery of this event. */
    readonly enqueue: (delivery: NewDelivery) => Effect.Effect<boolean, StorageError>;
    readonly due: (now: number, limit: number) => Effect.Effect<ReadonlyArray<DueDelivery>, StorageError>;
    /** Logs an attempt and applies its transition to the delivery and the webhook, atomically. */
    readonly recordAttempt: (
      delivery: Delivery,
      attempt: DeliveryAttempt,
      next: DeliveryState,
      health: WebhookHealth,
    ) => Effect.Effect<void, StorageError>;
    readonly deliveries: (
      webhookId: string,
      limit: number,
    ) => Effect.Effect<
      ReadonlyArray<{ readonly delivery: Delivery; readonly log: ReadonlyArray<DeliveryAttempt> }>,
      StorageError
    >;
  }
>()("@slack-mcp/server/WebhookStore") {}
