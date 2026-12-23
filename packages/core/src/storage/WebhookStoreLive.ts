import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import type { DeliveryState, WebhookHealth } from "../webhook/delivery.ts";
import { Delivery, DeliveryAttempt, Webhook } from "../webhook/schema.ts";
import { failing } from "./failing.ts";
import { SqlAtomic } from "./SqlAtomic.ts";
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

export const makeWebhookStore = Effect.fn("makeWebhookStore")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const atomic = yield* SqlAtomic;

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

  const insert = Effect.fn("WebhookStore.insert")(function* (stored: StoredWebhook) {
    yield* sql`INSERT INTO webhook (id, owner, url, format, secret, active, consecutive_failures, created_at)
        VALUES (${stored.webhook.id}, ${stored.webhook.owner}, ${stored.webhook.url}, ${stored.webhook.format},
                ${stored.sealedSecret}, ${stored.webhook.active ? 1 : 0}, ${stored.webhook.consecutiveFailures},
                ${stored.webhook.createdAt})`;
  }, failing("webhook.insert"));

  const find = Effect.fn("WebhookStore.find")(function* (id: string) {
    return Option.map(yield* findRow(id), toStored);
  }, failing("webhook.find"));

  const listByOwner = Effect.fn("WebhookStore.listByOwner")(function* (owner: string) {
    return (yield* ownerRows(owner)).map((row) => toStored(row).webhook);
  }, failing("webhook.list"));

  const remove = Effect.fn("WebhookStore.remove")(function* (id: string) {
    yield* sql`DELETE FROM webhook WHERE id = ${id}`;
  }, failing("webhook.remove"));

  const removeByOwner = Effect.fn("WebhookStore.removeByOwner")(function* (owner: string) {
    yield* sql`DELETE FROM webhook WHERE owner = ${owner}`;
  }, failing("webhook.removeByOwner"));

  const replaceSecret = Effect.fn("WebhookStore.replaceSecret")(function* (id: string, sealedSecret: string) {
    yield* atomic.run([
      sql`DELETE FROM webhook_secret_claim WHERE webhook_id = ${id}`,
      sql`UPDATE webhook SET secret = ${sealedSecret} WHERE id = ${id}`,
    ]);
  }, failing("webhook.secret"));

  const putClaim = Effect.fn("WebhookStore.putClaim")(function* (
    webhookId: string,
    nonceHash: string,
    expiresAt: number,
  ) {
    yield* atomic.run([
      sql`DELETE FROM webhook_secret_claim WHERE webhook_id = ${webhookId}`,
      sql`INSERT INTO webhook_secret_claim (nonce_hash, webhook_id, expires_at) VALUES (${nonceHash}, ${webhookId}, ${expiresAt})`,
    ]);
  }, failing("claim.put"));

  const takeClaim = Effect.fn("WebhookStore.takeClaim")(function* (nonceHash: string, now: number) {
    return Option.flatMap(yield* claimRow(nonceHash), (claim) =>
      claim.expiresAt > now ? Option.some(claim.webhookId) : Option.none(),
    );
  }, failing("claim.take"));

  const enqueue = Effect.fn("WebhookStore.enqueue")(function* (delivery: NewDelivery) {
    const rows =
      yield* sql`INSERT INTO webhook_delivery (id, webhook_id, event_id, event_type, payload, status, attempts, next_attempt_at, created_at)
        VALUES (${delivery.id}, ${delivery.webhookId}, ${delivery.eventId}, ${delivery.eventType}, ${delivery.payload},
                'Pending', 0, ${delivery.createdAt}, ${delivery.createdAt})
        ON CONFLICT (webhook_id, event_id) DO NOTHING
        RETURNING id`;
    return rows.length > 0;
  }, failing("delivery.enqueue"));

  const due = Effect.fn("WebhookStore.due")(function* (now: number, limit: number) {
    const rows = yield* dueRows({ now, limit });
    return rows.map(({ payload, ...delivery }) => ({ delivery, payload }));
  }, failing("delivery.due"));

  const recordAttempt = Effect.fn("WebhookStore.recordAttempt")(function* (
    delivery: Delivery,
    attempt: DeliveryAttempt,
    next: DeliveryState,
    health: WebhookHealth,
  ) {
    yield* atomic.run([
      sql`INSERT INTO webhook_attempt (delivery_id, attempt, at, outcome, status, duration_ms)
            VALUES (${delivery.id}, ${attempt.attempt}, ${attempt.at}, ${attempt.outcome}, ${attempt.status}, ${attempt.durationMillis})`,
      sql`UPDATE webhook_delivery SET status = ${next.status}, attempts = ${next.attempts}, next_attempt_at = ${next.nextAttemptAt}
            WHERE id = ${delivery.id}`,
      sql`UPDATE webhook SET active = ${health.active ? 1 : 0}, consecutive_failures = ${health.consecutiveFailures}
            WHERE id = ${delivery.webhookId}`,
      // A deactivated webhook's queue is abandoned rather than retried later.
      ...(health.active
        ? []
        : [
            sql`UPDATE webhook_delivery SET status = 'Dead', next_attempt_at = NULL
                  WHERE webhook_id = ${delivery.webhookId} AND status = 'Pending'`,
          ]),
    ]);
  }, failing("delivery.record"));

  const deliveries = Effect.fn("WebhookStore.deliveries")(function* (webhookId: string, limit: number) {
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
  }, failing("delivery.list"));

  return WebhookStore.of({
    insert,
    find,
    listByOwner,
    remove,
    removeByOwner,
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
