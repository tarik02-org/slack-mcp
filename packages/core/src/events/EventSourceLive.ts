import * as SlackCredentials from "@distilled.cloud/slack/Credentials";
import * as SlackRetry from "@distilled.cloud/slack/Retry";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";

import { ServerConfig } from "../config/ServerConfig.ts";
import { withSlackTelemetry } from "../slack/client.ts";
import * as SocketMode from "../slack/socket-mode.ts";
import { decodeEventCallback } from "./event.ts";
import { EventFeedFailed, EventSource } from "./EventSource.ts";
import type { EventFeed } from "./EventSource.ts";
import { received } from "./telemetry.ts";

/** Socket Mode over the platform's WebSocket. */
export const makeEventSource = Effect.fn("makeEventSource")(function* () {
  const config = yield* ServerConfig;
  const http = withSlackTelemetry(yield* HttpClient.HttpClient);
  const webSocket = yield* Socket.WebSocketConstructor;

  const events = (feed: EventFeed) =>
    SocketMode.envelopes.pipe(
      Stream.map((envelope) =>
        envelope.type === "events_api" ? Option.toArray(decodeEventCallback(envelope.payload)) : [],
      ),
      Stream.flattenIterable,
      Stream.tap(received("socket_mode")),
      Stream.provide(SlackCredentials.credentials({ token: feed.appToken, apiBaseUrl: config.server.slackApiUrl })),
      Stream.provideService(SlackRetry.Retry, { while: () => false }),
      Stream.provideService(HttpClient.HttpClient, http),
      Stream.provideService(Socket.WebSocketConstructor, webSocket),
      Stream.mapError((error) =>
        error._tag === "Unauthorized" || error._tag === "Forbidden"
          ? new EventFeedFailed({ message: "Slack refused the app token", reason: "TokenRefused", cause: error })
          : new EventFeedFailed({ message: `Socket Mode failed: ${error._tag}`, reason: "Transport", cause: error }),
      ),
    );

  return EventSource.of({ socketMode: true, events });
});

export const EventSourceLive = Layer.effect(EventSource, makeEventSource());

/** For request-scoped runtimes: no Socket Mode; events arrive over the HTTP Events API only. */
export const EventSourceNone = Layer.succeed(
  EventSource,
  EventSource.of({
    socketMode: false,
    events: () =>
      Stream.fail(
        new EventFeedFailed({ message: "Socket Mode is not available on this runtime", reason: "Unsupported" }),
      ),
  }),
);
