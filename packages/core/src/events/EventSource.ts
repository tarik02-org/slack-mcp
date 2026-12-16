import * as Context from "effect/Context";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";

import type { EventCallback } from "./event.ts";

/** A Socket Mode connection's app token; HTTP Events API deliveries arrive as requests instead. */
export interface EventFeed {
  readonly appToken: Redacted.Redacted;
}

/** The feed ended for good: Slack refused the app token, or the transport cannot recover. */
export class EventFeedFailed extends Schema.TaggedError<EventFeedFailed, { readonly brand: unique symbol }>()(
  "EventFeedFailed",
  {
    message: Schema.String,
    reason: Schema.Literals(["TokenRefused", "Transport", "Unsupported"]),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

/** Socket Mode event streams, where the runtime can hold a WebSocket open. */
export class EventSource extends Context.Service<
  EventSource,
  {
    /** Whether this runtime holds Socket Mode connections (not on request-scoped hosts). */
    readonly socketMode: boolean;
    /** Callbacks of the event types this server routes; others are dropped. Runs until interrupted. */
    readonly events: (feed: EventFeed) => Stream.Stream<EventCallback, EventFeedFailed>;
  }
>()("@slack-mcp/server/EventSource") {}
