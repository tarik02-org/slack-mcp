import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import { Filters, Target } from "../events/subscription.ts";
import { DeliveredEventJson, EndReason, Sinks, SubscriptionMode, subscriptionUri } from "../subscriptions/schema.ts";
import type { DeliveredEvent, SubscriptionRecord } from "../subscriptions/schema.ts";
import { isoAt } from "../timestamp.ts";
import { failing } from "./failing.ts";
import { SqlAtomic } from "./SqlAtomic.ts";
import { SubscriptionStore } from "./SubscriptionStore.ts";

const Row = Schema.Struct({
  id: Schema.String,
  owner: Schema.String,
  mode: SubscriptionMode,
  appId: Schema.String,
  teamId: Schema.String,
  userId: Schema.String,
  target: Schema.fromJsonString(Target),
  filters: Schema.fromJsonString(Filters),
  sinks: Schema.fromJsonString(Sinks),
  status: Schema.Literals(["Active", "Ended"]),
  endedReason: Schema.NullOr(EndReason),
  lifetimeMillis: Schema.NullOr(Schema.Finite),
  expiresAt: Schema.NullOr(Schema.Finite),
  memory: Schema.fromJsonString(Schema.Array(Schema.String)),
  readCursor: Schema.Finite,
});
const InboxRow = Schema.Struct({ seq: Schema.Finite, event: DeliveredEventJson });
const Bounds = Schema.Struct({ oldest: Schema.NullOr(Schema.Finite), latest: Schema.Finite });
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));
const encodeTarget = Schema.encodeEffect(Schema.fromJsonString(Target));
const encodeFilters = Schema.encodeEffect(Schema.fromJsonString(Filters));
const encodeSinks = Schema.encodeEffect(Schema.fromJsonString(Sinks));
const encodeDelivered = Schema.encodeEffect(DeliveredEventJson);

const toRecord = (row: typeof Row.Type): SubscriptionRecord => ({
  info: {
    id: row.id,
    uri: subscriptionUri(row.id),
    mode: row.mode,
    target: row.target,
    sinks: row.sinks,
    status: row.status,
    endedReason: row.endedReason,
    expiresAt: row.expiresAt === null ? null : isoAt(row.expiresAt),
  },
  owner: row.owner,
  appId: row.appId,
  teamId: row.teamId,
  userId: row.userId,
  filters: row.filters,
  lifetimeMillis: row.lifetimeMillis,
  expiresAt: row.expiresAt,
  memory: row.memory,
  readCursor: row.readCursor,
});

export const makeSubscriptionStore = Effect.fn("makeSubscriptionStore")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const atomic = yield* SqlAtomic;
  const columns = sql`id, owner, mode, app_id AS "appId", team_id AS "teamId", user_id AS "userId", target, filters,
    sinks, status, ended_reason AS "endedReason", lifetime_ms AS "lifetimeMillis", expires_at AS "expiresAt", memory,
    read_cursor AS "readCursor"`;

  const one = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: Row,
    execute: (id) => sql`SELECT ${columns} FROM subscription WHERE id = ${id}`,
  });
  const byOwner = SqlSchema.findAll({
    Request: Schema.String,
    Result: Row,
    execute: (owner) => sql`SELECT ${columns} FROM subscription WHERE owner = ${owner} ORDER BY created_at`,
  });
  const active = SqlSchema.findAll({
    Request: Schema.Struct({ appId: Schema.String, teamId: Schema.String }),
    Result: Row,
    execute: ({ appId, teamId }) =>
      sql`SELECT ${columns} FROM subscription WHERE app_id = ${appId} AND team_id = ${teamId} AND status = 'Active'`,
  });
  const dueRows = SqlSchema.findAll({
    Request: Schema.Finite,
    Result: Row,
    execute: (now) => sql`SELECT ${columns} FROM subscription WHERE expires_at IS NOT NULL AND expires_at <= ${now}`,
  });
  const passthroughRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: Row,
    execute: () => sql`SELECT ${columns} FROM subscription WHERE mode = 'Passthrough' AND status = 'Active'`,
  });
  const inboxRows = SqlSchema.findAll({
    Request: Schema.Struct({ id: Schema.String, after: Schema.Finite, limit: Schema.Finite }),
    Result: InboxRow,
    execute: ({ id, after, limit }) =>
      sql`SELECT seq, event FROM inbox_event WHERE subscription_id = ${id} AND seq > ${after} ORDER BY seq LIMIT ${limit}`,
  });
  const bounds = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: Bounds,
    execute: (id) =>
      sql`SELECT (SELECT MIN(seq) FROM inbox_event WHERE subscription_id = ${id}) AS oldest, next_seq - 1 AS latest
          FROM subscription WHERE id = ${id}`,
  });

  const insert = Effect.fn("SubscriptionStore.insert")(function* (record: SubscriptionRecord, createdAt: number) {
    yield* sql`INSERT INTO subscription (id, owner, mode, app_id, team_id, user_id, target, filters, sinks, status,
                   ended_reason, lifetime_ms, expires_at, memory, read_cursor, next_seq, created_at)
                 VALUES (${record.info.id}, ${record.owner}, ${record.info.mode}, ${record.appId}, ${record.teamId},
                   ${record.userId}, ${yield* encodeTarget(record.info.target)}, ${yield* encodeFilters(record.filters)},
                   ${yield* encodeSinks(record.info.sinks)}, ${record.info.status}, ${record.info.endedReason},
                   ${record.lifetimeMillis}, ${record.expiresAt}, ${yield* encodeJson(record.memory)}, 0, 1, ${createdAt})`;
  }, failing("subscription.insert"));

  const get = (id: string) => one(id).pipe(Effect.map(Option.map(toRecord)), failing("subscription.get"));
  const listByOwner = (owner: string) =>
    byOwner(owner).pipe(
      Effect.map((rows) => rows.map(toRecord)),
      failing("subscription.list"),
    );
  const activeFor = (appId: string, teamId: string) =>
    active({ appId, teamId }).pipe(
      Effect.map((rows) => rows.map(toRecord)),
      failing("subscription.active"),
    );

  const setMemory = Effect.fn("SubscriptionStore.setMemory")(function* (id: string, memory: ReadonlyArray<string>) {
    yield* sql`UPDATE subscription SET memory = ${yield* encodeJson(memory)} WHERE id = ${id}`;
  }, failing("subscription.memory"));

  const append = Effect.fn("SubscriptionStore.append")(function* (
    id: string,
    delivered: DeliveredEvent,
    receivedAt: number,
    capacity: number,
  ) {
    const event = yield* encodeDelivered(delivered);
    // One atomic step: take the next sequence number, store the event under it, drop what falls out.
    const results = yield* atomic.run([
      sql`UPDATE subscription SET next_seq = next_seq + 1 WHERE id = ${id}`,
      sql`INSERT INTO inbox_event (subscription_id, seq, event_id, event, received_at)
          SELECT id, next_seq - 1, ${delivered.eventId}, ${event}, ${receivedAt} FROM subscription WHERE id = ${id}`,
      sql`DELETE FROM inbox_event WHERE subscription_id = ${id}
          AND seq <= (SELECT next_seq - 1 FROM subscription WHERE id = ${id}) - ${capacity}`,
      sql`SELECT next_seq - 1 AS seq FROM subscription WHERE id = ${id}`,
    ]);
    return Number(results.at(-1)?.[0]?.["seq"] ?? 0);
  }, failing("inbox.append"));

  const readSince = Effect.fn("SubscriptionStore.readSince")(function* (id: string, afterSeq: number, limit: number) {
    const rows = yield* inboxRows({ id, after: afterSeq, limit });
    const range = Option.getOrElse(yield* bounds(id), () => ({ oldest: null, latest: 0 }));
    return {
      events: rows.map((row) => ({ seq: row.seq, delivered: row.event })),
      oldestSeq: range.oldest ?? range.latest + 1,
      latestSeq: range.latest,
    };
  }, failing("inbox.read"));

  const markRead = (id: string, seq: number, expiresAt: number | null) =>
    (expiresAt === null
      ? sql`UPDATE subscription SET read_cursor = MAX(read_cursor, ${seq}) WHERE id = ${id}`
      : sql`UPDATE subscription SET read_cursor = MAX(read_cursor, ${seq}), expires_at = ${expiresAt} WHERE id = ${id}`
    ).pipe(Effect.asVoid, failing("subscription.markRead"));

  const end = (id: string, reason: string, forgetAt: number) =>
    sql`UPDATE subscription SET status = 'Ended', ended_reason = ${reason}, expires_at = ${forgetAt}
        WHERE id = ${id} AND status = 'Active'`.pipe(Effect.asVoid, failing("subscription.end"));

  const due = (now: number) =>
    dueRows(now).pipe(
      Effect.map((rows) => rows.map(toRecord)),
      failing("subscription.due"),
    );
  const remove = (id: string) =>
    sql`DELETE FROM subscription WHERE id = ${id}`.pipe(Effect.asVoid, failing("subscription.remove"));

  const firstDelivery = (eventId: string, now: number) =>
    sql`INSERT INTO processed_event (event_id, received_at) VALUES (${eventId}, ${now})
        ON CONFLICT (event_id) DO NOTHING RETURNING event_id`.pipe(
      Effect.map((rows) => rows.length > 0),
      failing("event.dedupe"),
    );

  const countActive = sql`SELECT COUNT(*) AS count FROM subscription WHERE status = 'Active'`.pipe(
    Effect.map((rows) => Number(rows[0]?.["count"] ?? 0)),
    failing("subscription.countActive"),
  );

  const prune = (before: number) =>
    Effect.andThen(
      sql`DELETE FROM inbox_event WHERE received_at < ${before}`,
      sql`DELETE FROM processed_event WHERE received_at < ${before}`,
    ).pipe(Effect.asVoid, failing("prune"));

  const endPassthrough = Effect.fn("SubscriptionStore.endPassthrough")(function* (reason: string, forgetAt: number) {
    const rows = yield* passthroughRows(undefined);
    yield* sql`UPDATE subscription SET status = 'Ended', ended_reason = ${reason}, expires_at = ${forgetAt}
                 WHERE mode = 'Passthrough' AND status = 'Active'`;
    return rows.map(toRecord);
  }, failing("subscription.endPassthrough"));

  return SubscriptionStore.of({
    insert,
    get,
    listByOwner,
    activeFor,
    setMemory,
    append,
    readSince,
    markRead,
    end,
    due,
    remove,
    firstDelivery,
    prune,
    countActive,
    endPassthrough,
  });
});

export const SubscriptionStoreLive = Layer.effect(SubscriptionStore, makeSubscriptionStore());
