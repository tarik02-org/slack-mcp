import * as Credential from "@slack-mcp/slack/credential";
import { SlackClientLive } from "@slack-mcp/slack/client-live";
import * as SocketMode from "@slack-mcp/slack/socket-mode";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import type * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";

import { ServerConfig } from "../config/ServerConfig.ts";
import { eventsReceived } from "../observability/metrics.ts";
import { decodeEventCallback } from "./event.ts";
import type { EventCallback } from "./event.ts";
import { EventFeedFailed, EventSource } from "./EventSource.ts";
import type { EventFeed } from "./EventSource.ts";

/** Counts and trace-logs each event a feed yields. */
const received = (transport: "socket_mode" | "http") => (event: EventCallback) =>
  Effect.all([
    Metric.update(Metric.withAttributes(eventsReceived, { transport }), 1),
    Effect.logTrace("Slack event received").pipe(
      Effect.annotateLogs({ transport, eventId: event.event_id, type: event.event.type, teamId: event.team_id }),
    ),
  ]);

export const makeEventSource = Effect.fn("makeEventSource")(function* () {
  const config = yield* ServerConfig;
  const http = yield* HttpClient.HttpClient;
  const webSocket = yield* Socket.WebSocketConstructor;

  const socketMode = (appToken: EventFeed & { readonly _tag: "SocketMode" }) =>
    SocketMode.envelopes.pipe(
      Stream.map((envelope) =>
        envelope.type === "events_api" ? Option.toArray(decodeEventCallback(envelope.payload)) : [],
      ),
      Stream.flattenIterable,
      Stream.tap(received("socket_mode")),
      Stream.provide(
        SlackClientLive({
          credential: Credential.Credential.AppToken({ token: appToken.appToken }),
          apiUrl: config.server.slackApiUrl,
        }),
      ),
      Stream.provideService(HttpClient.HttpClient, http),
      Stream.provideService(Socket.WebSocketConstructor, webSocket),
      Stream.mapError((error) =>
        error._tag === "SlackUnauthorized" || error._tag === "SlackForbidden"
          ? new EventFeedFailed({ message: "Slack refused the app token", reason: "TokenRefused", cause: error })
          : new EventFeedFailed({ message: `Socket Mode failed: ${error._tag}`, reason: "Transport", cause: error }),
      ),
    );

  /** Verified HTTP deliveries, for every `Http` feed to filter by app. */
  const httpDeliveries = yield* PubSub.unbounded<{ readonly appId: string; readonly payload: Schema.Json }>();

  const httpFeed = (appId: string) =>
    Stream.fromPubSub(httpDeliveries).pipe(
      Stream.filter((delivery) => delivery.appId === appId),
      Stream.map((delivery) => Option.toArray(decodeEventCallback(delivery.payload))),
      Stream.flattenIterable,
      Stream.tap(received("http")),
    );

  const events = (feed: EventFeed) => (feed._tag === "SocketMode" ? socketMode(feed) : httpFeed(feed.appId));

  const publishHttp = (appId: string, payload: Schema.Json) =>
    Effect.asVoid(PubSub.publish(httpDeliveries, { appId, payload }));

  return EventSource.of({ events, publishHttp });
});

export const EventSourceLive = Layer.effect(EventSource, makeEventSource());
