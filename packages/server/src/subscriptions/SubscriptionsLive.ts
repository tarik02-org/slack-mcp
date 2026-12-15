import * as McpServer from "effect/ai/McpServer";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import { ownerKey } from "../auth/principal.ts";
import type { Principal } from "../auth/principal.ts";
import { ServerConfig } from "../config/ServerConfig.ts";
import type { EventCallback } from "../events/event.ts";
import { EventAuthorizations } from "../events/EventAuthorizations.ts";
import { EventSource } from "../events/EventSource.ts";
import { route } from "../events/subscription.ts";
import type { Filters, ThreadMemory, Viewer } from "../events/subscription.ts";
import { isoAt } from "../timestamp.ts";
import { Webhooks } from "../webhook/Webhooks.ts";
import { SubscriptionNotFound, SubscriptionRejected } from "./error.ts";
import { encodeDeliveredEvent, subscriptionUri } from "./schema.ts";
import type { DeliveredEvent, EndReason, SubscriptionInfo } from "./schema.ts";
import { Subscriptions } from "./Subscriptions.ts";
import type { SubscribeRequest } from "./Subscriptions.ts";

const defaultLifetime = Duration.hours(1);
const maxLifetime = Duration.hours(24);
/** An ended subscription stays readable this long, so clients can learn why it ended. */
const tombstoneLifetime = Duration.hours(1);
/** Passthrough webhooks without a live subscription are removed after this grace. */
const webhookGrace = Duration.hours(1);
const inboxCapacity = 200;
/** Event ids remembered to drop Slack's redeliveries. */
const seenCapacity = 10_000;

interface Entry {
  readonly info: SubscriptionInfo;
  readonly owner: string;
  readonly feedKey: string;
  readonly viewer: Viewer;
  readonly filters: Filters;
  readonly lifetimeMillis: number;
  readonly expiresAt: number;
  readonly inbox: ReadonlyArray<DeliveredEvent>;
  readonly dropped: number;
  readonly memory: ThreadMemory;
}

const utf8 = new TextEncoder();

export const makeSubscriptions = Effect.fn("makeSubscriptions")(function* () {
  const config = yield* ServerConfig;
  const server = yield* McpServer.McpServer;
  const eventSource = yield* EventSource;
  const authorizations = yield* EventAuthorizations;
  const webhooks = yield* Webhooks;
  const digest = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const entries = yield* Ref.make(new Map<string, Entry>());
  const seen = yield* Ref.make(new Set<string>());
  /** One Socket Mode connection per app token, shared by every subscription that brought it. */
  const feeds = yield* FiberMap.make<string>();
  const feedTokens = new Map<string, Redacted.Redacted>();

  const notify = (uri: string) => server.notifications["notifications/resources/updated"]({ uri });

  /** Remembers `eventId`; `false` when it was already delivered. */
  const firstDelivery = (eventId: string) =>
    Ref.modify(seen, (ids) => {
      if (ids.has(eventId)) {
        return [false, ids];
      }
      const next = new Set(ids).add(eventId);
      if (next.size > seenCapacity) {
        const oldest = next.values().next();
        if (oldest.done !== true) {
          next.delete(oldest.value);
        }
      }
      return [true, next];
    });

  /** Ends subscriptions: their resources say why, their webhooks get `subscription.ended`. */
  const end = Effect.fn("Subscriptions.end")(function* (ids: ReadonlyArray<string>, reason: EndReason) {
    const now = yield* Clock.currentTimeMillis;
    const ended = yield* Ref.modify(entries, (current) => {
      const next = new Map(current);
      const changed: Array<Entry> = [];
      for (const id of ids) {
        const entry = current.get(id);
        if (entry === undefined || entry.info.status === "Ended") {
          continue;
        }
        const expiresAt = now + Duration.toMillis(tombstoneLifetime);
        const tombstone: Entry = {
          ...entry,
          expiresAt,
          info: { ...entry.info, status: "Ended", endedReason: reason, expiresAt: isoAt(expiresAt) },
        };
        next.set(id, tombstone);
        changed.push(tombstone);
      }
      return [changed, next];
    });
    for (const entry of ended) {
      if (entry.info.sinks.mcp) {
        yield* notify(entry.info.uri);
      }
      if (entry.info.sinks.webhookId !== null) {
        yield* webhooks
          .publish(entry.info.sinks.webhookId, {
            id: `ended_${entry.info.id}`,
            type: "subscription.ended",
            data: { subscriptionId: entry.info.id, reason },
          })
          .pipe(Effect.catchTag("StorageError", () => Effect.logWarning("could not queue subscription.ended")));
      }
    }
    yield* releaseFeeds();
  });

  const dispatch = Effect.fn("Subscriptions.dispatch")(function* (feedKey: string, callback: EventCallback) {
    if (!(yield* firstDelivery(callback.event_id))) {
      return;
    }
    const delivered: DeliveredEvent = {
      eventId: callback.event_id,
      eventTime: callback.event_time,
      teamId: callback.team_id,
      event: callback.event,
    };
    const candidates = [...(yield* Ref.get(entries)).values()].filter(
      (entry) => entry.feedKey === feedKey && entry.info.status === "Active",
    );
    const appToken = feedTokens.get(feedKey);
    if (candidates.length === 0 || appToken === undefined) {
      return;
    }
    const allowed = yield* authorizations.authorizedAmong(
      appToken,
      callback,
      new Set(candidates.map((entry) => entry.viewer.userId)),
    );

    const matched = yield* Ref.modify(entries, (current) => {
      const next = new Map(current);
      const hits: Array<Entry> = [];
      for (const [id, entry] of current) {
        if (
          entry.feedKey !== feedKey ||
          entry.info.status !== "Active" ||
          entry.viewer.teamId !== callback.team_id ||
          !allowed.has(entry.viewer.userId)
        ) {
          continue;
        }
        const routed = route(entry.info.target, entry.filters, entry.viewer, entry.memory, callback.event);
        if (!routed.matched) {
          next.set(id, { ...entry, memory: routed.memory });
          continue;
        }
        const inbox = entry.info.sinks.mcp ? [...entry.inbox, delivered] : entry.inbox;
        const overflow = Math.max(0, inbox.length - inboxCapacity);
        const updated = {
          ...entry,
          memory: routed.memory,
          inbox: inbox.slice(overflow),
          dropped: entry.dropped + overflow,
        };
        next.set(id, updated);
        hits.push(updated);
      }
      return [hits, next];
    });

    const data = yield* encodeDeliveredEvent(delivered).pipe(Effect.orDie);
    for (const entry of matched) {
      if (entry.info.sinks.mcp) {
        yield* notify(entry.info.uri);
      }
      if (entry.info.sinks.webhookId !== null) {
        yield* webhooks
          .publish(entry.info.sinks.webhookId, {
            id: callback.event_id,
            type: `slack.${callback.event.type}`,
            data: { subscriptionId: entry.info.id, ...data },
          })
          .pipe(Effect.catchTag("StorageError", () => Effect.logWarning("could not queue a webhook delivery")));
      }
    }
  });

  const runFeed = (feedKey: string, appToken: Redacted.Redacted) =>
    eventSource.events({ _tag: "SocketMode", appToken }).pipe(
      Stream.runForEach((callback) => dispatch(feedKey, callback)),
      Effect.catchTag("EventFeedFailed", (error) =>
        Effect.logWarning(`event feed ended: ${error.message}`).pipe(
          Effect.annotateLogs({ reason: error.reason }),
          Effect.andThen(Ref.get(entries)),
          Effect.flatMap((current) =>
            end(
              [...current.values()].filter((entry) => entry.feedKey === feedKey).map((entry) => entry.info.id),
              "FeedFailed",
            ),
          ),
        ),
      ),
    );

  /** Stops feeds no active subscription uses any more. */
  const releaseFeeds = Effect.fn("Subscriptions.releaseFeeds")(function* () {
    const used = new Set(
      [...(yield* Ref.get(entries)).values()]
        .filter((entry) => entry.info.status === "Active")
        .map((entry) => entry.feedKey),
    );
    // Collected first: removing a key while iterating the map would skip entries.
    const stale = Array.from(feeds, ([key]) => key).filter((key) => !used.has(key));
    for (const key of stale) {
      feedTokens.delete(key);
    }
    yield* Effect.forEach(stale, (key) => FiberMap.remove(feeds, key), { discard: true });
  });

  const owned = Effect.fn("Subscriptions.owned")(function* (principal: Principal, id: string) {
    const entry = (yield* Ref.get(entries)).get(id);
    if (entry === undefined || entry.owner !== ownerKey(principal)) {
      return yield* new SubscriptionNotFound({ message: `no subscription ${id}`, id });
    }
    return entry;
  });

  const subscribe = Effect.fn("Subscriptions.subscribe")(function* (principal: Principal, request: SubscribeRequest) {
    if (principal._tag === "HostedUser") {
      // TODO(hosted): durable subscriptions with an SQLite inbox.
      return yield* new SubscriptionRejected({
        message: "durable subscriptions are not available yet",
        reason: "HostedUnavailable",
      });
    }
    const appToken = principal.appToken;
    if (appToken === undefined) {
      return yield* new SubscriptionRejected({
        message: "send X-Slack-App-Token (xapp-, connections:write) to receive events",
        reason: "NoAppToken",
      });
    }
    if (!request.sinks.mcp && request.sinks.webhookId === null) {
      return yield* new SubscriptionRejected({
        message: "choose MCP notifications, a webhook, or both",
        reason: "NoSink",
      });
    }
    const owner = ownerKey(principal);
    if (request.sinks.webhookId !== null) {
      yield* webhooks
        .get(owner, request.sinks.webhookId)
        .pipe(
          Effect.catchTag("WebhookNotFound", (error) =>
            Effect.fail(new SubscriptionRejected({ message: error.message, reason: "WebhookNotFound" })),
          ),
        );
    }
    const current = yield* Ref.get(entries);
    const live = [...current.values()].filter((entry) => entry.owner === owner && entry.info.status === "Active");
    if (live.length >= config.passthrough.limits.maxSubscriptions) {
      return yield* new SubscriptionRejected({
        message: `at most ${config.passthrough.limits.maxSubscriptions} subscriptions per token`,
        reason: "TooManySubscriptions",
      });
    }

    const id = yield* random.uuidV4();
    const now = yield* Clock.currentTimeMillis;
    const lifetimeMillis = Math.min(
      request.ttlMinutes === undefined ? Duration.toMillis(defaultLifetime) : request.ttlMinutes * 60_000,
      Duration.toMillis(maxLifetime),
    );
    const expiresAt = now + lifetimeMillis;
    const feedKey = yield* digest.digestHex(Digest.sha256, utf8.encode(Redacted.value(appToken)));
    const info: SubscriptionInfo = {
      id,
      uri: subscriptionUri(id),
      target: request.target,
      sinks: request.sinks,
      status: "Active",
      endedReason: null,
      expiresAt: isoAt(expiresAt),
    };
    yield* Ref.update(entries, (map) =>
      new Map(map).set(id, {
        info,
        owner,
        feedKey,
        viewer: { teamId: principal.identity.teamId, userId: principal.identity.userId },
        filters: request.filters,
        lifetimeMillis,
        expiresAt,
        inbox: [],
        dropped: 0,
        memory: [],
      }),
    );
    feedTokens.set(feedKey, appToken);
    yield* FiberMap.run(feeds, feedKey, { onlyIfMissing: true })(runFeed(feedKey, appToken));
    return info;
  });

  const unsubscribe = Effect.fn("Subscriptions.unsubscribe")(function* (principal: Principal, id: string) {
    yield* owned(principal, id);
    yield* end([id], "Unsubscribed");
  });

  const list = Effect.fn("Subscriptions.list")(function* (principal: Principal) {
    const owner = ownerKey(principal);
    return [...(yield* Ref.get(entries)).values()].filter((entry) => entry.owner === owner).map((entry) => entry.info);
  });

  const read = Effect.fn("Subscriptions.read")(function* (principal: Principal, id: string) {
    const entry = yield* owned(principal, id);
    const expiresAt =
      entry.info.status === "Active" ? (yield* Clock.currentTimeMillis) + entry.lifetimeMillis : entry.expiresAt;
    const info = { ...entry.info, expiresAt: isoAt(expiresAt) };
    yield* Ref.update(entries, (map) => new Map(map).set(id, { ...entry, info, expiresAt, inbox: [], dropped: 0 }));
    return { subscription: info, events: entry.inbox, dropped: entry.dropped };
  });

  const sweep = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const current = yield* Ref.get(entries);
    const expired = [...current.values()].filter((entry) => entry.expiresAt <= now);
    yield* end(
      expired.filter((entry) => entry.info.status === "Active").map((entry) => entry.info.id),
      "Expired",
    );
    const gone = new Set(expired.filter((entry) => entry.info.status === "Ended").map((entry) => entry.info.id));
    yield* Ref.update(entries, (map) => new Map([...map].filter(([id]) => !gone.has(id))));

    // Passthrough stores nothing beyond its sessions: webhooks of owners with no live subscription go.
    const liveOwners = new Set(
      [...(yield* Ref.get(entries)).values()]
        .filter((entry) => entry.info.status === "Active")
        .map((entry) => entry.owner),
    );
    yield* webhooks
      .removeIdlePassthrough(liveOwners, now - Duration.toMillis(webhookGrace))
      .pipe(Effect.catchTag("StorageError", () => Effect.logWarning("could not remove idle passthrough webhooks")));
  });
  yield* sweep.pipe(Effect.repeat(Schedule.spaced(Duration.minutes(1))), Effect.forkScoped);

  return Subscriptions.of({ subscribe, unsubscribe, list, read });
});

export const SubscriptionsLive = Layer.effect(Subscriptions, makeSubscriptions());
