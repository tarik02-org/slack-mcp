import * as Credential from "@slack-mcp/slack/credential";
import { SlackClientLive } from "@slack-mcp/slack/client-live";
import * as SocketMode from "@slack-mcp/slack/socket-mode";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";

import { ServerConfig } from "../config/ServerConfig.ts";
import { decodeEventCallback } from "./event.ts";
import { EventFeedFailed, EventSource } from "./EventSource.ts";
import type { EventFeed } from "./EventSource.ts";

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
          ? new EventFeedFailed({ message: "Slack refused the app token", reason: "TokenRefused" })
          : new EventFeedFailed({ message: `Socket Mode failed: ${error._tag}`, reason: "Transport" }),
      ),
    );

  const events = (feed: EventFeed) =>
    feed._tag === "SocketMode"
      ? socketMode(feed)
      : // TODO(hosted): the `POST /slack/events/:appId` route verifies the signature and publishes here.
        Stream.never;

  return EventSource.of({ events });
});

export const EventSourceLive = Layer.effect(EventSource, makeEventSource());
