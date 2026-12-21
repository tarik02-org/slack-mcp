/** Subscriptions to Slack events, delivered as MCP notifications, the Events extension, and webhooks. */
import * as Conversations from "@distilled.cloud/slack/conversations";
import * as Search from "@distilled.cloud/slack/search";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { CurrentPrincipal } from "../../auth/principal.ts";
import type { Principal } from "../../auth/principal.ts";
import { ServerConfig } from "../../config/ServerConfig.ts";
import { backfillQuery, threadsFromMatches } from "../../events/backfill.ts";
import type { Target, ThreadMemory } from "../../events/subscription.ts";
import { decodeSlackSearchMatch } from "../../slack/shapes.ts";
import { SubscriptionInfo } from "../../subscriptions/schema.ts";
import { Subscriptions } from "../../subscriptions/Subscriptions.ts";
import { invalid, notFound, serverFailures, ToolFailure } from "./failure.ts";
import { SlackCalls } from "./SlackCalls.ts";

const dependencies = [CurrentPrincipal];

export const Subscribe = Tool.make("subscribe", {
  description:
    "Watch Slack for events. Targets: `thread` (replies, edits, deletions, reactions to the parent), `channel`, `mentions`, `direct_messages`, `addressed_to_me` (DMs, mentions, threads you take part in, reactions to your messages; seeded from your recent messages). Events go to the returned resource URI (notifications/resources/updated; read it for the events), the Events extension event `slack.subscription`, and/or a webhook from webhooks_create. In bring-your-own-token mode it needs the X-Slack-App-Token header (unless the server runs the app's events itself) and ends after ttl_minutes without a read of its resource (default 60 in bring-your-own-token mode; when signed in, and at most, the server's idle limit, 7 days unless configured).",
  parameters: Schema.Struct({
    target: Schema.Literals(["thread", "channel", "mentions", "direct_messages", "addressed_to_me"]),
    channel: Schema.optionalKey(Schema.String.annotate({ description: "Required for `thread` and `channel`." })),
    thread_ts: Schema.optionalKey(Schema.String.annotate({ description: "The thread parent's `ts`, for `thread`." })),
    include_own: Schema.optionalKey(Schema.Boolean.annotate({ description: "Also deliver your own events." })),
    notify: Schema.optionalKey(
      Schema.Boolean.annotate({ description: "Deliver through MCP (resource and Events extension; default true)." }),
    ),
    webhook_id: Schema.optionalKey(Schema.String.annotate({ description: "Also deliver to this webhook." })),
    ttl_minutes: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  }),
  success: SubscriptionInfo,
  failure: ToolFailure,
  dependencies,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Idempotent, false);

export const ListSubscriptions = Tool.make("list_subscriptions", {
  description: "Your subscriptions, including recently ended ones and why they ended.",
  success: Schema.Struct({ subscriptions: Schema.Array(SubscriptionInfo) }),
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, true);

export const Unsubscribe = Tool.make("unsubscribe", {
  description: "End a subscription. Its webhook receives `subscription.ended`.",
  parameters: Schema.Struct({ subscription_id: Schema.String }),
  failure: ToolFailure,
  dependencies,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Idempotent, true);

export const SubscriptionTools = Toolkit.make(Subscribe, ListSubscriptions, Unsubscribe);

/** Pages of `search.messages` read for the backfill. */
const backfillPages = 3;

export const SubscriptionToolsLive = SubscriptionTools.toLayer(
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    const slack = yield* SlackCalls;
    const subscriptions = yield* Subscriptions;

    /** Threads the user posted in recently; a failed search (e.g. no `search:read`) starts empty. */
    const backfill = Effect.fn("Tools.backfill")(
      function* (principal: Principal) {
        const days = config.subscriptions.backfillDays;
        if (days === 0) {
          return [] satisfies ThreadMemory;
        }
        const query = backfillQuery(principal.identity.userId, days, yield* Clock.currentTimeMillis);
        const matches: Array<{ channelId: string | undefined; ts: string | undefined; permalink: string | undefined }> =
          [];
        for (let page = 1; page <= backfillPages; page++) {
          const answer = yield* slack.run(
            principal,
            Search.searchMessages({ query, count: 100, page, sort: "timestamp" }),
          );
          for (const raw of answer.messages?.matches ?? []) {
            const match = Option.getOrUndefined(decodeSlackSearchMatch(raw));
            if (match !== undefined) {
              matches.push({ channelId: match.channel?.id, ts: match.ts, permalink: match.permalink });
            }
          }
          if (page >= (answer.messages?.paging?.pages ?? 1)) {
            break;
          }
        }
        return threadsFromMatches(matches);
      },
      Effect.catchTag("ToolFailure", (error) =>
        Effect.logWarning("addressed_to_me backfill skipped").pipe(
          Effect.annotateLogs({ code: error.code }),
          Effect.as<ThreadMemory>([]),
        ),
      ),
    );

    return SubscriptionTools.of({
      subscribe: Effect.fn("Tools.subscribe")(function* (params) {
        const principal = yield* CurrentPrincipal;
        const target: Target = yield* Match.value(params.target).pipe(
          Match.when("thread", () =>
            params.channel === undefined || params.thread_ts === undefined
              ? invalid("channel and thread_ts are required for a thread")
              : // The thread must be visible to the token; Slack answers thread_not_found otherwise.
                slack
                  .run(
                    principal,
                    Conversations.conversationsReplies({ channel: params.channel, ts: params.thread_ts, limit: 1 }),
                  )
                  .pipe(Effect.as<Target>({ _tag: "Thread", channel: params.channel, threadTs: params.thread_ts })),
          ),
          Match.when("channel", () =>
            params.channel === undefined
              ? invalid("channel is required for a channel")
              : slack
                  .run(principal, Conversations.conversationsInfo({ channel: params.channel }))
                  .pipe(Effect.as<Target>({ _tag: "Channel", channel: params.channel })),
          ),
          Match.when("mentions", () => Effect.succeed<Target>({ _tag: "Mentions" })),
          Match.when("direct_messages", () => Effect.succeed<Target>({ _tag: "DirectMessages" })),
          Match.when("addressed_to_me", () => Effect.succeed<Target>({ _tag: "AddressedToMe" })),
          Match.exhaustive,
        );
        const memory = target._tag === "AddressedToMe" ? yield* backfill(principal) : [];
        return yield* subscriptions
          .subscribe(principal, {
            target,
            filters: { includeOwn: params.include_own === true },
            sinks: { mcp: params.notify !== false, webhookId: params.webhook_id ?? null },
            ttlMinutes: params.ttl_minutes,
            memory,
          })
          .pipe(
            Effect.catchTag("SubscriptionRejected", (error) =>
              Effect.fail(new ToolFailure({ message: error.message, code: error.reason })),
            ),
          );
      }, serverFailures),

      list_subscriptions: Effect.fn("Tools.list_subscriptions")(function* () {
        return { subscriptions: yield* subscriptions.list(yield* CurrentPrincipal) };
      }, serverFailures),

      unsubscribe: Effect.fn("Tools.unsubscribe")(function* (params) {
        yield* subscriptions
          .unsubscribe(yield* CurrentPrincipal, params.subscription_id)
          .pipe(Effect.catchTag("SubscriptionNotFound", notFound));
      }, serverFailures),
    });
  }),
);
