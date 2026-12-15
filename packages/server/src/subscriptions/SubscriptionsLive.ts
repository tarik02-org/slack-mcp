import * as McpServer from "effect/ai/McpServer";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import type { Principal } from "../auth/principal.ts";
import { ServerConfig } from "../config/ServerConfig.ts";
import type { EventCallback } from "../events/event.ts";
import { EventSource } from "../events/EventSource.ts";
import { matches } from "../events/subscription.ts";
import type { Filters, Target, Viewer } from "../events/subscription.ts";
import { SubscriptionNotFound, SubscriptionRejected } from "./error.ts";
import type { DeliveredEvent, SubscriptionInfo } from "./schema.ts";
import { subscriptionUri } from "./schema.ts";
import { Subscriptions } from "./Subscriptions.ts";

/** A passthrough subscription lives this long after its last read. */
const idleLifetime = Duration.hours(1);
const inboxCapacity = 200;
/** Event ids remembered to drop Slack's redeliveries. */
const seenCapacity = 10_000;

interface Entry {
  readonly info: SubscriptionInfo;
  readonly owner: string;
  readonly feedKey: string;
  readonly viewer: Viewer;
  readonly filters: Filters;
  readonly expiresAt: number;
  readonly inbox: ReadonlyArray<DeliveredEvent>;
  readonly dropped: number;
}

const utf8 = new TextEncoder();
const isoAt = (millis: number) => DateTime.formatIso(DateTime.makeUnsafe(millis));

export const makeSubscriptions = Effect.fn("makeSubscriptions")(function* () {
  const config = yield* ServerConfig;
  const server = yield* McpServer.McpServer;
  const eventSource = yield* EventSource;
  const digest = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const entries = yield* Ref.make(new Map<string, Entry>());
  const seen = yield* Ref.make(new Set<string>());
  /** One Socket Mode connection per app token, shared by every subscription that brought it. */
  const feeds = yield* FiberMap.make<string>();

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
    const updated = yield* Ref.modify(entries, (current) => {
      const next = new Map(current);
      const uris: Array<string> = [];
      for (const [id, entry] of current) {
        if (
          entry.feedKey !== feedKey ||
          entry.viewer.teamId !== callback.team_id ||
          !matches(entry.info.target, entry.filters, entry.viewer, callback.event)
        ) {
          continue;
        }
        const inbox = [...entry.inbox, delivered];
        const overflow = Math.max(0, inbox.length - inboxCapacity);
        next.set(id, { ...entry, inbox: inbox.slice(overflow), dropped: entry.dropped + overflow });
        uris.push(entry.info.uri);
      }
      return [uris, next];
    });
    yield* Effect.forEach(updated, (uri) => server.notifications["notifications/resources/updated"]({ uri }), {
      discard: true,
    });
  });

  const runFeed = (feedKey: string, appToken: Redacted.Redacted) =>
    eventSource.events({ _tag: "SocketMode", appToken }).pipe(
      Stream.runForEach((callback) => dispatch(feedKey, callback)),
      Effect.catchTag("EventFeedFailed", (error) =>
        Effect.logWarning(`event feed ended: ${error.message}`).pipe(Effect.annotateLogs({ reason: error.reason })),
      ),
    );

  /** Stops feeds no subscription uses any more. */
  const releaseFeeds = Effect.fn("Subscriptions.releaseFeeds")(function* () {
    const used = new Set([...(yield* Ref.get(entries)).values()].map((entry) => entry.feedKey));
    // Collected first: removing a key while iterating the map would skip entries.
    const stale = Array.from(feeds, ([key]) => key).filter((key) => !used.has(key));
    yield* Effect.forEach(stale, (key) => FiberMap.remove(feeds, key), { discard: true });
  });

  const owned = Effect.fn("Subscriptions.owned")(function* (principal: Principal, id: string) {
    const entry = (yield* Ref.get(entries)).get(id);
    if (entry === undefined || entry.owner !== ownerOf(principal)) {
      return yield* new SubscriptionNotFound({ message: `no subscription ${id}`, id });
    }
    return entry;
  });

  const subscribe = Effect.fn("Subscriptions.subscribe")(function* (
    principal: Principal,
    target: Target,
    filters: Filters,
  ) {
    if (principal._tag === "HostedUser") {
      // TODO(hosted): durable subscriptions with an SQLite inbox and webhook sinks.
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
    const owner = ownerOf(principal);
    const current = yield* Ref.get(entries);
    if (
      [...current.values()].filter((entry) => entry.owner === owner).length >=
      config.passthrough.limits.maxSubscriptions
    ) {
      return yield* new SubscriptionRejected({
        message: `at most ${config.passthrough.limits.maxSubscriptions} subscriptions per token`,
        reason: "TooManySubscriptions",
      });
    }

    const id = yield* random.uuidV4();
    const now = yield* Clock.currentTimeMillis;
    const expiresAt = now + Duration.toMillis(idleLifetime);
    const feedKey = yield* digest.digestHex(Digest.sha256, utf8.encode(Redacted.value(appToken)));
    const info: SubscriptionInfo = { id, uri: subscriptionUri(id), target, expiresAt: isoAt(expiresAt) };
    yield* Ref.update(entries, (map) =>
      new Map(map).set(id, {
        info,
        owner,
        feedKey,
        viewer: { teamId: principal.identity.teamId, userId: principal.identity.userId },
        filters,
        expiresAt,
        inbox: [],
        dropped: 0,
      }),
    );
    yield* FiberMap.run(feeds, feedKey, { onlyIfMissing: true })(runFeed(feedKey, appToken));
    return info;
  });

  const unsubscribe = Effect.fn("Subscriptions.unsubscribe")(function* (principal: Principal, id: string) {
    yield* owned(principal, id);
    yield* Ref.update(entries, (map) => {
      const next = new Map(map);
      next.delete(id);
      return next;
    });
    yield* releaseFeeds();
  });

  const read = Effect.fn("Subscriptions.read")(function* (principal: Principal, id: string) {
    const entry = yield* owned(principal, id);
    const expiresAt = (yield* Clock.currentTimeMillis) + Duration.toMillis(idleLifetime);
    const info = { ...entry.info, expiresAt: isoAt(expiresAt) };
    yield* Ref.update(entries, (map) => new Map(map).set(id, { ...entry, info, expiresAt, inbox: [], dropped: 0 }));
    return { subscription: info, events: entry.inbox, dropped: entry.dropped };
  });

  const expire = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    yield* Ref.update(entries, (map) => new Map([...map].filter(([, entry]) => entry.expiresAt > now)));
    yield* releaseFeeds();
  });
  yield* expire.pipe(Effect.repeat(Schedule.spaced(Duration.minutes(1))), Effect.forkScoped);

  return Subscriptions.of({ subscribe, unsubscribe, read });
});

/** Passthrough subscriptions belong to the user token that created them. */
const ownerOf = (principal: Principal) =>
  principal._tag === "Passthrough" ? `token:${principal.tokenKey}` : `user:${principal.userId}`;

export const SubscriptionsLive = Layer.effect(Subscriptions, makeSubscriptions());
