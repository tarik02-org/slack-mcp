import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";

import type { EventCallback } from "./event.ts";

/** How an app's events reach this server. */
export type EventFeed =
  | { readonly _tag: "SocketMode"; readonly appToken: Redacted.Redacted }
  | { readonly _tag: "Http"; readonly appId: string };

/** The feed ended for good: Slack refused the app token, or the transport cannot recover. */
export class EventFeedFailed extends Schema.TaggedError<EventFeedFailed, { readonly brand: unique symbol }>()(
  "EventFeedFailed",
  {
    message: Schema.String,
    reason: Schema.Literals(["TokenRefused", "Transport"]),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

/** Every transport (Socket Mode, HTTP Events API) produces the same stream of decoded callbacks. */
export class EventSource extends Context.Service<
  EventSource,
  {
    /** Callbacks of the event types this server routes; others are dropped. Runs until interrupted. */
    readonly events: (feed: EventFeed) => Stream.Stream<EventCallback, EventFeedFailed>;
    /** Hands an HTTP Events API delivery (already verified) to the app's `Http` feed. */
    readonly publishHttp: (appId: string, payload: Schema.Json) => Effect.Effect<void>;
  }
>()("@slack-mcp/server/EventSource") {}
