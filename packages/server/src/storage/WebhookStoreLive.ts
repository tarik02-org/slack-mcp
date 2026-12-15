import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import * as SqlSchema from "effect/sql/SqlSchema";

import type { DeliveryState, WebhookHealth } from "../webhook/delivery.ts";
import { Delivery, DeliveryAttempt, Webhook } from "../webhook/schema.ts";
import { StorageError } from "./error.ts";
import { WebhookStore } from "./WebhookStore.ts";
import type { NewDelivery, StoredWebhook } from "./WebhookStore.ts";

const WebhookRow = Schema.Struct({
  ...Webhook.fields,
  active: Schema.Int,
  sealedSecret: Schema.String,
});
const DueRow = Schema.Struct({ ...Delivery.fields, payload: Schema.String });
const ClaimRow = Schema.Struct({ webhookId: Schema.String, expiresAt: Schema.Finite });
const AttemptRow = Schema.Struct({ ...DeliveryAttempt.fields, deliveryId: Schema.String });

const toStored = (row: typeof WebhookRow.Type): StoredWebhook => ({
  webhook: {
    id: row.id,
    owner: row.owner,
    url: row.url,
    format: row.format,
    active: row.active === 1,
    consecutiveFailures: row.consecutiveFailures,
    createdAt: row.createdAt,
  },
  sealedSecret: row.sealedSecret,
});

/** Every store error is one tag naming its operation; SQL text and rows stay out of it. */
const failing =
  (operation: string) =>
  <A, R>(effect: Effect.Effect<A, SqlError.SqlError | Schema.SchemaError, R>) =>
    effect.pipe(
      Effect.catchTags({
        SqlError: () => Effect.fail(new StorageError({ message: `storage failed: ${operation}`, operation })),
        SchemaError: () => Effect.fail(new StorageError({ message: `unreadable row: ${operation}`, operation })),
      }),
    );

export const makeWebhookStore = Effect.fn("makeWebhookStore")(function* () {
  const sql = yield* SqlClient.SqlClient;

  const webhookColumns = sql`id, owner, url, format, active, consecutive_failures AS "consecutiveFailures", created_at AS "createdAt", secret AS "sealedSecret"`;
  const deliveryColumns = sql`id, webhook_id AS "webhookId", event_id AS "eventId", event_type AS "eventType", status, attempts, next_attempt_at AS "nextAttemptAt", created_at AS "createdAt"`;

  const findRow = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: WebhookRow,
    execute: (id) => sql`SELECT ${webhookColumns} FROM webhook WHERE id = ${id}`,
  });
  const ownerRows = SqlSchema.findAll({
    Request: Schema.String,
    Result: WebhookRow,
    execute: (owner) => sql`SELECT ${webhookColumns} FROM webhook WHERE owner = ${owner} ORDER BY created_at`,
  });
  const claimRow = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: ClaimRow,
    execute: (hash) =>
      sql`DELETE FROM webhook_secret_claim WHERE nonce_hash = ${hash} RETURNING webhook_id AS "webhookId", expires_at AS "expiresAt"`,
  });
  const dueRows = SqlSchema.findAll({
    Request: Schema.Struct({ now: Schema.Finite, limit: Schema.Int }),
    Result: DueRow,
    execute: ({ now, limit }) =>
      sql`SELECT ${deliveryColumns}, payload FROM webhook_delivery
          WHERE status = 'Pending' AND next_attempt_at <= ${now}
          ORDER BY next_attempt_at LIMIT ${limit}`,
  });
  const deliveryRows = SqlSchema.findAll({
    Request: Schema.Struct({ webhookId: Schema.String, limit: Schema.Int }),
    Result: Delivery,
    execute: ({ webhookId, limit }) =>
      sql`SELECT ${deliveryColumns} FROM webhook_delivery WHERE webhook_id = ${webhookId}
          ORDER BY created_at DESC LIMIT ${limit}`,
  });
  const attemptRows = SqlSchema.findAll({
    Request: Schema.Array(Schema.String),
    Result: AttemptRow,
    execute: (ids) =>
      sql`SELECT delivery_id AS "deliveryId", attempt, at, outcome, status, duration_ms AS "durationMillis"
          FROM webhook_attempt WHERE ${sql.in("delivery_id", ids)} ORDER BY attempt`,
  });

  const insert = (stored: StoredWebhook) =>
    sql`INSERT INTO webhook (id, owner, url, format, secret, active, consecutive_failures, created_at)
        VALUES (${stored.webhook.id}, ${stored.webhook.owner}, ${stored.webhook.url}, ${stored.webhook.format},
                ${stored.sealedSecret}, ${stored.webhook.active ? 1 : 0}, ${stored.webhook.consecutiveFailures},
                ${stored.webhook.createdAt})`.pipe(Effect.asVoid, failing("webhook.insert"));

  const find = (id: string) => findRow(id).pipe(Effect.map(Option.map(toStored)), failing("webhook.find"));

  const listByOwner = (owner: string) =>
    ownerRows(owner).pipe(
      Effect.map((rows) => rows.map((row) => toStored(row).webhook)),
      failing("webhook.list"),
    );

  const remove = (id: string) =>
    sql`DELETE FROM webhook WHERE id = ${id}`.pipe(Effect.asVoid, failing("webhook.remove"));
  const removeByOwner = (owner: string) =>
    sql`DELETE FROM webhook WHERE owner = ${owner}`.pipe(Effect.asVoid, failing("webhook.removeByOwner"));
  const removeIdlePassthrough = (keep: ReadonlySet<string>, createdBefore: number) =>
    (keep.size === 0
      ? sql`DELETE FROM webhook WHERE owner LIKE 'token:%' AND created_at < ${createdBefore}`
      : sql`DELETE FROM webhook WHERE owner LIKE 'token:%' AND created_at < ${createdBefore} AND NOT ${sql.in("owner", [...keep])}`
    ).pipe(Effect.asVoid, failing("webhook.removeIdlePassthrough"));
  const replaceSecret = (id: string, sealedSecret: string) =>
    sql`UPDATE webhook SET secret = ${sealedSecret} WHERE id = ${id}`.pipe(Effect.asVoid, failing("webhook.secret"));

  const putClaim = (webhookId: string, nonceHash: string, expiresAt: number) =>
    sql
      .withTransaction(
        Effect.andThen(
          sql`DELETE FROM webhook_secret_claim WHERE webhook_id = ${webhookId}`,
          sql`INSERT INTO webhook_secret_claim (nonce_hash, webhook_id, expires_at) VALUES (${nonceHash}, ${webhookId}, ${expiresAt})`,
        ),
      )
      .pipe(Effect.asVoid, failing("claim.put"));

  const takeClaim = (nonceHash: string, now: number) =>
    claimRow(nonceHash).pipe(
      Effect.map(Option.flatMap((claim) => (claim.expiresAt > now ? Option.some(claim.webhookId) : Option.none()))),
      failing("claim.take"),
    );

  const enqueue = (delivery: NewDelivery) =>
    sql`INSERT INTO webhook_delivery (id, webhook_id, event_id, event_type, payload, status, attempts, next_attempt_at, created_at)
        VALUES (${delivery.id}, ${delivery.webhookId}, ${delivery.eventId}, ${delivery.eventType}, ${delivery.payload},
                'Pending', 0, ${delivery.createdAt}, ${delivery.createdAt})
        ON CONFLICT (webhook_id, event_id) DO NOTHING
        RETURNING id`.pipe(
      Effect.map((rows) => rows.length > 0),
      failing("delivery.enqueue"),
    );

  const due = (now: number, limit: number) =>
    dueRows({ now, limit }).pipe(
      Effect.map((rows) =>
        rows.map(({ payload, ...delivery }) => ({
          delivery,
          payload,
        })),
      ),
      failing("delivery.due"),
    );

  const recordAttempt = (delivery: Delivery, attempt: DeliveryAttempt, next: DeliveryState, health: WebhookHealth) =>
    sql
      .withTransaction(
        Effect.all(
          [
            sql`INSERT INTO webhook_attempt (delivery_id, attempt, at, outcome, status, duration_ms)
                VALUES (${delivery.id}, ${attempt.attempt}, ${attempt.at}, ${attempt.outcome}, ${attempt.status}, ${attempt.durationMillis})`,
            sql`UPDATE webhook_delivery SET status = ${next.status}, attempts = ${next.attempts}, next_attempt_at = ${next.nextAttemptAt}
                WHERE id = ${delivery.id}`,
            sql`UPDATE webhook SET active = ${health.active ? 1 : 0}, consecutive_failures = ${health.consecutiveFailures}
                WHERE id = ${delivery.webhookId}`,
            // A deactivated webhook's queue is abandoned rather than retried later.
            health.active
              ? Effect.void
              : sql`UPDATE webhook_delivery SET status = 'Dead', next_attempt_at = NULL
                    WHERE webhook_id = ${delivery.webhookId} AND status = 'Pending'`,
          ],
          { discard: true },
        ),
      )
      .pipe(failing("delivery.record"));

  const deliveries = (webhookId: string, limit: number) =>
    Effect.gen(function* () {
      const rows = yield* deliveryRows({ webhookId, limit });
      const attempts = rows.length === 0 ? [] : yield* attemptRows(rows.map((row) => row.id));
      return rows.map((delivery) => ({
        delivery,
        log: attempts
          .filter((attempt) => attempt.deliveryId === delivery.id)
          .map((attempt) => ({
            attempt: attempt.attempt,
            at: attempt.at,
            outcome: attempt.outcome,
            status: attempt.status,
            durationMillis: attempt.durationMillis,
          })),
      }));
    }).pipe(failing("delivery.list"));

  return WebhookStore.of({
    insert,
    find,
    listByOwner,
    remove,
    removeByOwner,
    removeIdlePassthrough,
    replaceSecret,
    putClaim,
    takeClaim,
    enqueue,
    due,
    recordAttempt,
    deliveries,
  });
});

export const WebhookStoreLive = Layer.effect(WebhookStore, makeWebhookStore());
