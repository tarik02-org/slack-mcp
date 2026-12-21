import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import type * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { ownerKey } from "../auth/principal.ts";
import type { Principal } from "../auth/principal.ts";
import { featuresOf } from "../config/schema.ts";
import { ServerConfig } from "../config/ServerConfig.ts";
import { decodeEventCallback } from "../events/event.ts";
import type { EventCallback } from "../events/event.ts";
import { EventAuthorizations } from "../events/EventAuthorizations.ts";
import { EventSource } from "../events/EventSource.ts";
import type { EventFeed } from "../events/EventSource.ts";
import { received } from "../events/telemetry.ts";
import { route } from "../events/subscription.ts";
import { eventsRouted, subscriptionsActive, subscriptionsEnded } from "../observability/metrics.ts";
import { SubscriptionStore } from "../storage/SubscriptionStore.ts";
import { isoAt } from "../timestamp.ts";
import { Webhooks } from "../webhook/Webhooks.ts";
import { SubscriptionNotFound, SubscriptionRejected } from "./error.ts";
import { encodeDeliveredEvent, subscriptionUri } from "./schema.ts";
import type { DeliveredEvent, EndReason, InboxEvent, SubscriptionInfo, SubscriptionRecord } from "./schema.ts";
import { Subscriptions } from "./Subscriptions.ts";
import type { SubscribeRequest } from "./Subscriptions.ts";

const defaultPassthroughLifetime = Duration.hours(1);
/** Agents watch every thread they post to and rarely unsubscribe, so forgotten watches must idle out. */
const defaultHostedLifetime = Duration.days(7);
const maxLifetime = Duration.days(7);
/** An ended subscription stays readable this long, so clients can learn why it ended. */
const tombstoneLifetime = Duration.hours(1);
/** The inbox keeps this many events per subscription, for this long. */
const inboxCapacity = 1000;
const inboxRetention = Duration.hours(24);
const readLimit = 1000;
/** Subscriptions of passthrough tokens whose app id `auth.test` did not report. */
const unknownApp = "-";

/** What the live stream of a subscription carries. */
type LiveItem =
  | { readonly _tag: "Event"; readonly subscriptionId: string; readonly event: InboxEvent }
  | { readonly _tag: "Ended"; readonly subscriptionId: string };

const utf8 = new TextEncoder();

export const makeSubscriptions = Effect.fn("makeSubscriptions")(function* () {
  const config = yield* ServerConfig;
  const eventSource = yield* EventSource;
  const authorizations = yield* EventAuthorizations;
  const webhooks = yield* Webhooks;
  const store = yield* SubscriptionStore;
  const digest = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;

  const feeds = yield* FiberMap.make<string>();
  /** App tokens by feed, for `apps.event.authorizations.list`. */
  const feedTokens = new Map<string, Redacted.Redacted>();
  /** The client feed each passthrough subscription depends on (in memory: tokens are never stored). */
  const passthroughFeeds = new Map<string, string>();
  const live = yield* PubSub.unbounded<LiveItem>();

  const updates = yield* PubSub.unbounded<string>();
  const notify = (uri: string) => PubSub.publish(updates, uri);

  /** Whether the server receives the app's events itself (Socket Mode or the HTTP Events API). */
  const hasServerFeed = (appId: string) =>
    config.apps.some((candidate) => candidate.id === appId && candidate.events._tag !== "None");

  const publishWebhook = (webhookId: string, event: Parameters<typeof webhooks.publish>[1]) =>
    webhooks
      .publish(webhookId, event)
      .pipe(
        Effect.catchTag("StorageError", (error) =>
          Effect.logWarning("could not queue a webhook delivery", Cause.fail(error)),
        ),
      );

  /** Ends subscriptions: their resources say why, streams complete, webhooks get `subscription.ended`. */
  const end = Effect.fn("Subscriptions.end")(function* (records: ReadonlyArray<SubscriptionRecord>, reason: EndReason) {
    const forgetAt = (yield* Clock.currentTimeMillis) + Duration.toMillis(tombstoneLifetime);
    for (const record of records) {
      if (record.info.status === "Ended") {
        continue;
      }
      yield* store.end(record.info.id, reason, forgetAt);
      yield* Metric.update(Metric.withAttributes(subscriptionsEnded, { reason }), 1);
      yield* Effect.logInfo("subscription ended").pipe(
        Effect.annotateLogs({ subscription: record.info.id, reason, target: record.info.target._tag }),
      );
      passthroughFeeds.delete(record.info.id);
      yield* PubSub.publish(live, { _tag: "Ended", subscriptionId: record.info.id });
      if (record.info.sinks.mcp) {
        yield* notify(record.info.uri);
      }
      if (record.info.sinks.webhookId !== null) {
        yield* publishWebhook(record.info.sinks.webhookId, {
          id: `ended_${record.info.id}`,
          type: "subscription.ended",
          data: { subscriptionId: record.info.id, reason },
        });
      }
    }
    yield* releaseFeeds();
  });

  const deliver = Effect.fn("Subscriptions.deliver")(function* (record: SubscriptionRecord, delivered: DeliveredEvent) {
    yield* Effect.logDebug("event delivered to a subscription").pipe(
      Effect.annotateLogs({
        subscription: record.info.id,
        eventId: delivered.eventId,
        inbox: record.info.sinks.mcp,
        webhook: record.info.sinks.webhookId ?? "-",
      }),
    );
    if (record.info.sinks.mcp) {
      yield* Metric.update(Metric.withAttributes(eventsRouted, { sink: "inbox" }), 1);
      const seq = yield* store.append(record.info.id, delivered, yield* Clock.currentTimeMillis, inboxCapacity);
      yield* PubSub.publish(live, { _tag: "Event", subscriptionId: record.info.id, event: { seq, delivered } });
      yield* notify(record.info.uri);
    }
    if (record.info.sinks.webhookId !== null) {
      yield* Metric.update(Metric.withAttributes(eventsRouted, { sink: "webhook" }), 1);
      const data = yield* encodeDeliveredEvent(delivered).pipe(Effect.orDie);
      yield* publishWebhook(record.info.sinks.webhookId, {
        id: delivered.eventId,
        type: `slack.${delivered.event.type}`,
        data: { subscriptionId: record.info.id, ...data },
      });
    }
  });

  const dispatch = Effect.fn("Subscriptions.dispatch")(function* (feedKey: string, callback: EventCallback) {
    if (!(yield* store.firstDelivery(callback.event_id, yield* Clock.currentTimeMillis))) {
      yield* Effect.logTrace("duplicate Slack event ignored").pipe(Effect.annotateLogs({ eventId: callback.event_id }));
      return;
    }
    const known = yield* store.activeFor(callback.api_app_id, callback.team_id);
    const unknown = (yield* store.activeFor(unknownApp, callback.team_id)).filter(
      (record) => passthroughFeeds.get(record.info.id) === feedKey,
    );
    const candidates = [...known, ...unknown];
    if (candidates.length === 0) {
      return;
    }
    const users = new Set(candidates.map((record) => record.userId));
    const token = feedTokens.get(feedKey);
    const allowed =
      token !== undefined
        ? yield* authorizations.authorizedAmong(token, callback, users)
        : callback.authorizations === undefined
          ? users
          : new Set(callback.authorizations.map((authorization) => authorization.user_id));

    const delivered: DeliveredEvent = {
      eventId: callback.event_id,
      eventTime: callback.event_time,
      teamId: callback.team_id,
      event: callback.event,
    };
    for (const record of candidates) {
      if (!allowed.has(record.userId)) {
        continue;
      }
      const viewer = { teamId: record.teamId, userId: record.userId };
      const routed = route(record.info.target, record.filters, viewer, record.memory, callback.event);
      if (routed.memory !== record.memory) {
        yield* store.setMemory(record.info.id, routed.memory);
      }
      if (routed.matched) {
        yield* deliver(record, delivered);
      }
    }
  });

  const runFeed = (feedKey: string, feed: EventFeed) =>
    eventSource.events(feed).pipe(
      Stream.runForEach((callback) =>
        dispatch(feedKey, callback).pipe(
          Effect.catchTag("StorageError", (error) =>
            Effect.logError("an event could not be routed", Cause.fail(error)).pipe(
              Effect.annotateLogs({ operation: error.operation }),
            ),
          ),
        ),
      ),
      Effect.catchTag("EventFeedFailed", (error) =>
        Effect.logWarning(`event feed ended: ${error.message}`, Cause.fail(error)).pipe(
          Effect.annotateLogs({ reason: error.reason }),
          Effect.andThen(
            Effect.forEach(
              [...passthroughFeeds].filter(([, key]) => key === feedKey),
              ([id]) => store.get(id),
            ),
          ),
          Effect.flatMap((found) => end(found.flatMap(Option.toArray), "FeedFailed")),
          Effect.catchTag("StorageError", (cause) =>
            Effect.logError("could not end the subscriptions of a failed feed", Cause.fail(cause)),
          ),
        ),
      ),
    );

  /** Stops client feeds no active passthrough subscription uses any more; server-held feeds stay. */
  const releaseFeeds = Effect.fn("Subscriptions.releaseFeeds")(function* () {
    const used = new Set(passthroughFeeds.values());
    // Collected first: removing a key while iterating the map would skip entries.
    const stale = Array.from(feeds, ([key]) => key).filter((key) => key.startsWith("client:") && !used.has(key));
    for (const key of stale) {
      feedTokens.delete(key);
    }
    yield* Effect.forEach(stale, (key) => FiberMap.remove(feeds, key), { discard: true });
  });

  const owned = Effect.fn("Subscriptions.owned")(function* (principal: Principal, id: string) {
    const record = yield* store.get(id);
    if (Option.isNone(record) || record.value.owner !== ownerKey(principal)) {
      return yield* new SubscriptionNotFound({ message: `no subscription ${id}`, id });
    }
    return record.value;
  });

  const subscribe = Effect.fn("Subscriptions.subscribe")(function* (principal: Principal, request: SubscribeRequest) {
    if (!request.sinks.mcp && request.sinks.webhookId === null) {
      return yield* new SubscriptionRejected({ message: "choose MCP delivery, a webhook, or both", reason: "NoSink" });
    }
    const owner = ownerKey(principal);
    const appId = principal.identity.appId ?? unknownApp;
    const serverFeed = hasServerFeed(appId);
    const clientToken = principal._tag === "Passthrough" ? principal.appToken : undefined;
    if (!serverFeed && clientToken === undefined) {
      return yield* new SubscriptionRejected(
        principal._tag === "Passthrough"
          ? { message: "send X-Slack-App-Token (xapp-, connections:write) to receive events", reason: "NoAppToken" }
          : { message: "this app has no event transport configured", reason: "NoEventFeed" },
      );
    }
    if (!serverFeed && !eventSource.socketMode) {
      return yield* new SubscriptionRejected({
        message: "this deployment receives events only for its configured apps",
        reason: "NoEventFeed",
      });
    }
    if (request.sinks.webhookId !== null && !featuresOf(config).webhooks) {
      return yield* new SubscriptionRejected({ message: "webhooks are turned off here", reason: "WebhooksDisabled" });
    }
    if (request.sinks.webhookId !== null) {
      yield* webhooks
        .get(owner, request.sinks.webhookId)
        .pipe(
          Effect.catchTag("WebhookNotFound", (error) =>
            Effect.fail(new SubscriptionRejected({ message: error.message, reason: "WebhookNotFound" })),
          ),
        );
    }
    const active = (yield* store.listByOwner(owner)).filter((record) => record.info.status === "Active");
    if (active.length >= config.limits.maxSubscriptions) {
      return yield* new SubscriptionRejected({
        message: `at most ${config.limits.maxSubscriptions} active subscriptions`,
        reason: "TooManySubscriptions",
      });
    }

    const mode = principal._tag === "Passthrough" ? "Passthrough" : "Hosted";
    const requested = request.ttlMinutes === undefined ? undefined : Duration.minutes(request.ttlMinutes);
    const lifetime =
      requested !== undefined
        ? Duration.min(requested, maxLifetime)
        : mode === "Passthrough"
          ? defaultPassthroughLifetime
          : defaultHostedLifetime;
    const lifetimeMillis = Duration.toMillis(lifetime);
    const now = yield* Clock.currentTimeMillis;
    const expiresAt = now + lifetimeMillis;
    const id = yield* random.uuidV4();
    const info: SubscriptionInfo = {
      id,
      uri: subscriptionUri(id),
      mode,
      target: request.target,
      sinks: request.sinks,
      status: "Active",
      endedReason: null,
      expiresAt: isoAt(expiresAt),
    };
    yield* store.insert(
      {
        info,
        owner,
        appId,
        teamId: principal.identity.teamId,
        userId: principal.identity.userId,
        filters: request.filters,
        lifetimeMillis,
        expiresAt,
        memory: request.memory,
        readCursor: 0,
      },
      now,
    );
    yield* Effect.logInfo("subscription created").pipe(
      Effect.annotateLogs({
        subscription: id,
        target: info.target._tag,
        mode: info.mode,
        inbox: info.sinks.mcp,
        webhook: info.sinks.webhookId ?? "-",
      }),
    );

    // The server's own feed for a configured app runs already; otherwise the client's token feeds it.
    if (!serverFeed && clientToken !== undefined) {
      const feedKey = `client:${yield* digest.digestHex(Digest.sha256, utf8.encode(Redacted.value(clientToken)))}`;
      passthroughFeeds.set(id, feedKey);
      feedTokens.set(feedKey, clientToken);
      yield* Effect.logDebug("client event feed starting").pipe(Effect.annotateLogs({ subscription: id }));
      yield* FiberMap.run(feeds, feedKey, { onlyIfMissing: true })(runFeed(feedKey, { appToken: clientToken }));
    }
    return info;
  });

  const unsubscribe = Effect.fn("Subscriptions.unsubscribe")(function* (principal: Principal, id: string) {
    yield* end([yield* owned(principal, id)], "Unsubscribed");
  });

  const list = Effect.fn("Subscriptions.list")(function* (principal: Principal) {
    return (yield* store.listByOwner(ownerKey(principal))).map((record) => record.info);
  });

  const read = Effect.fn("Subscriptions.read")(function* (principal: Principal, id: string) {
    const record = yield* owned(principal, id);
    const page = yield* store.readSince(id, record.readCursor, readLimit);
    const last = page.events.at(-1)?.seq ?? record.readCursor;
    const extended =
      record.info.status === "Active" && record.lifetimeMillis !== null
        ? (yield* Clock.currentTimeMillis) + record.lifetimeMillis
        : null;
    yield* store.markRead(id, last, extended);
    return {
      subscription: {
        ...record.info,
        expiresAt: extended === null ? record.info.expiresAt : isoAt(extended),
      },
      events: page.events.map((event) => event.delivered),
      dropped: Math.max(0, page.oldestSeq - record.readCursor - 1),
    };
  });

  const poll = Effect.fn("Subscriptions.poll")(function* (
    principal: Principal,
    id: string,
    after: number | null,
    max: number,
  ) {
    yield* owned(principal, id);
    const head = yield* store.readSince(id, Number.MAX_SAFE_INTEGER, 1);
    const from = after ?? head.latestSeq;
    const page = yield* store.readSince(id, from, max);
    return {
      events: page.events,
      cursor: page.events.at(-1)?.seq ?? from,
      truncated: from < page.oldestSeq - 1,
      hasMore: page.events.length === max,
    };
  });

  const stream = Effect.fn("Subscriptions.stream")(function* (principal: Principal, id: string, after: number | null) {
    const record = yield* owned(principal, id);
    // Subscribe before reading the backlog, so nothing published in between is lost; duplicates are cut by seq.
    const subscription = yield* PubSub.subscribe(live);
    const head = yield* store.readSince(id, Number.MAX_SAFE_INTEGER, 1);
    const from = after ?? head.latestSeq;
    const backlog = yield* store.readSince(id, from, readLimit);
    let last = backlog.events.at(-1)?.seq ?? from;
    const liveEvents = Stream.fromSubscription(subscription).pipe(
      Stream.filter((item) => item.subscriptionId === id),
      Stream.takeWhile((item): item is Extract<LiveItem, { readonly _tag: "Event" }> => item._tag === "Event"),
      Stream.map((item) => item.event),
      Stream.filter((event) => {
        const fresh = event.seq > last;
        last = Math.max(last, event.seq);
        return fresh;
      }),
    );
    return {
      cursor: from,
      truncated: from < backlog.oldestSeq - 1,
      events:
        record.info.status === "Ended"
          ? Stream.fromIterable(backlog.events)
          : Stream.concat(Stream.fromIterable(backlog.events), liveEvents),
    };
  });

  const sweep = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const due = yield* store.due(now);
    yield* end(
      due.filter((record) => record.info.status === "Active"),
      "Expired",
    );
    yield* Effect.forEach(
      due.filter((record) => record.info.status === "Ended"),
      (record) => store.remove(record.info.id),
      { discard: true },
    );
    yield* store.prune(now - Duration.toMillis(inboxRetention));
    yield* Metric.update(subscriptionsActive, yield* store.countActive);
  }).pipe(Effect.catchTag("StorageError", (error) => Effect.logError("subscription sweep failed", Cause.fail(error))));

  const runFeeds = Effect.gen(function* () {
    // A restart loses every client token, so passthrough subscriptions cannot be fed any more.
    const orphaned = yield* store
      .endPassthrough("Restarted", (yield* Clock.currentTimeMillis) + Duration.toMillis(tombstoneLifetime))
      .pipe(Effect.orDie);
    for (const record of orphaned) {
      if (record.info.sinks.webhookId !== null) {
        yield* publishWebhook(record.info.sinks.webhookId, {
          id: `ended_${record.info.id}`,
          type: "subscription.ended",
          data: { subscriptionId: record.info.id, reason: "Restarted" },
        });
      }
    }
    for (const app of config.apps) {
      yield* Effect.logInfo("event feed starting").pipe(
        Effect.annotateLogs({ app: app.id, transport: app.events._tag }),
      );
      if (app.events._tag !== "SocketMode") {
        continue;
      }
      const key = `app:${app.id}`;
      const feed = { appToken: app.events.appToken };
      feedTokens.set(key, feed.appToken);
      yield* FiberMap.run(feeds, key)(runFeed(key, feed).pipe(Effect.repeat(Schedule.spaced(Duration.seconds(30)))));
    }
    return yield* Effect.never;
  });

  /** An HTTP Events API delivery: routed now, so a request-scoped runtime finishes it within the request. */
  const ingest = Effect.fn("Subscriptions.ingest")(function* (appId: string, payload: Schema.Json) {
    const callback = decodeEventCallback(payload);
    if (Option.isNone(callback)) {
      return;
    }
    yield* received("http")(callback.value);
    yield* dispatch(`app:${appId}`, callback.value).pipe(
      Effect.catchTag("StorageError", (error) =>
        Effect.logError("an event could not be routed", Cause.fail(error)).pipe(
          Effect.annotateLogs({ operation: error.operation }),
        ),
      ),
    );
  });

  return Subscriptions.of({
    subscribe,
    unsubscribe,
    list,
    read,
    poll,
    stream,
    updated: Stream.fromPubSub(updates),
    ingest,
    runFeeds,
    sweep,
  });
});

export const SubscriptionsLive = Layer.effect(Subscriptions, makeSubscriptions());
