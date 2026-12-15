/**
 * Subscriptions as MCP resources (`slack://subscriptions/{id}`, update notifications) and as the
 * Events extension event `slack.subscription` (poll and push), for clients that negotiate it.
 */
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { CurrentPrincipal } from "../auth/principal.ts";
import type { StorageError } from "../storage/error.ts";
import type { SubscriptionNotFound } from "../subscriptions/error.ts";
import { DeliveredEvent, encodeSubscriptionEventsJson } from "../subscriptions/schema.ts";
import type { InboxEvent } from "../subscriptions/schema.ts";
import { Subscriptions } from "../subscriptions/Subscriptions.ts";
import { isoAt } from "../timestamp.ts";

/** Cursors are inbox sequence numbers; anything else starts at the newest event. */
const parseCursor = (cursor: string | null) => (cursor !== null && /^\d+$/.test(cursor) ? Number(cursor) : null);

const occurrence = (event: InboxEvent) => ({
  eventId: event.delivered.eventId,
  timestamp: isoAt(event.delivered.eventTime * 1000),
  data: event.delivered,
});

const eventErrors = <A, R>(effect: Effect.Effect<A, SubscriptionNotFound | StorageError, R>) =>
  effect.pipe(
    Effect.catchTags({
      SubscriptionNotFound: (error) => Effect.fail(new McpSchema.NotFound({ message: error.message })),
      StorageError: (error) =>
        Effect.logError("subscription events failed", Cause.fail(error)).pipe(
          Effect.andThen(Effect.fail(McpSchema.InternalError.notImplemented)),
        ),
    }),
  );

export const SubscriptionResource = Layer.unwrap(
  Effect.gen(function* () {
    const subscriptions = yield* Subscriptions;
    return McpServer.resource`slack://subscriptions/${Schema.String}`({
      name: "Slack subscription events",
      description:
        "A subscription and its events since the previous read, as JSON. Reading extends an idle subscription.",
      mimeType: "application/json",
      content: Effect.fn("SubscriptionResource.content")(function* (_uri, id) {
        const principal = yield* CurrentPrincipal;
        return yield* encodeSubscriptionEventsJson(yield* subscriptions.read(principal, id));
      }),
    });
  }),
);

export const SubscriptionEvent = Layer.unwrap(
  Effect.gen(function* () {
    const subscriptions = yield* Subscriptions;
    return McpServer.event({
      name: "slack.subscription",
      description:
        "Events of one of your subscriptions (create it with the `subscribe` tool). Cursors are inbox positions; events older than 24 hours, or beyond the last 1000, are gone.",
      parameters: Schema.Struct({ subscription_id: Schema.String }),
      payload: DeliveredEvent,
      poll: Effect.fn("SubscriptionEvent.poll")(function* (args, request) {
        const page = yield* subscriptions.poll(
          yield* CurrentPrincipal,
          args.subscription_id,
          parseCursor(request.cursor),
          Math.min(request.maxEvents ?? 100, 500),
        );
        return {
          events: page.events.map(occurrence),
          cursor: String(page.cursor),
          truncated: page.truncated,
          hasMore: page.hasMore,
          nextPollMs: page.hasMore ? 0 : 10_000,
        };
      }, eventErrors),
      stream: Effect.fn("SubscriptionEvent.stream")(function* (args, request) {
        const view = yield* subscriptions.stream(
          yield* CurrentPrincipal,
          args.subscription_id,
          parseCursor(request.cursor),
        );
        return {
          cursor: String(view.cursor),
          truncated: view.truncated,
          items: view.events.pipe(
            Stream.map((event) => ({
              _tag: "Event" as const,
              cursor: String(event.seq),
              eventId: event.delivered.eventId,
              timestamp: isoAt(event.delivered.eventTime * 1000),
              data: event.delivered,
            })),
          ),
        };
      }, eventErrors),
    });
  }),
);
