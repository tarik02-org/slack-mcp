import * as Credential from "@slack-mcp/slack/credential";
import { SlackClientLive } from "@slack-mcp/slack/client-live";
import * as Chat from "@slack-mcp/slack/web/chat";
import * as Conversations from "@slack-mcp/slack/web/conversations";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";

import { attribute } from "../attribution/footer.ts";
import { CurrentPrincipal } from "../auth/principal.ts";
import type { Principal } from "../auth/principal.ts";
import { ServerConfig } from "../config/ServerConfig.ts";
import { Subscriptions } from "../subscriptions/Subscriptions.ts";
import { slackFailures } from "./failure.ts";
import { SlackTools, ToolFailure } from "./tools.ts";

export const ToolsLive = SlackTools.toLayer(
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    const http = yield* HttpClient.HttpClient;
    const subscriptions = yield* Subscriptions;

    /** Runs a Slack call with the principal's user token. */
    const asPrincipal = Effect.fnUntraced(function* (principal: Principal) {
      if (principal._tag === "HostedUser") {
        // TODO(hosted): decrypt the user's stored token.
        return yield* new ToolFailure({ message: "hosted mode is not available yet", code: "hosted_unavailable" });
      }
      return SlackClientLive({
        credential: Credential.Credential.UserToken({ token: principal.userToken }),
        apiUrl: config.server.slackApiUrl,
      });
    });

    /** The configured app's attribution, else passthrough's, named after the token's app. */
    const attributionOf = (principal: Principal) => {
      const app = config.apps.find((candidate) => candidate.id === principal.identity.appId);
      return {
        policy: app?.attribution ?? config.passthrough.attribution,
        appName: app?.name ?? principal.identity.appName ?? "Slack MCP",
      };
    };

    return SlackTools.of({
      send_message: Effect.fn("Tools.send_message")(function* (params) {
        const principal = yield* CurrentPrincipal;
        const client = yield* asPrincipal(principal);
        const { policy, appName } = attributionOf(principal);
        const message = yield* attribute({ text: params.text, blocks: params.blocks }, policy, appName).pipe(
          Effect.catchTag("MessageRejected", (error) =>
            Effect.fail(new ToolFailure({ message: error.message, code: error.reason })),
          ),
        );
        const sent = yield* Chat.postMessage({
          channel: params.channel,
          blocks: message.blocks,
          ...(message.text === undefined ? {} : { text: message.text }),
          ...(params.thread_ts === undefined ? {} : { thread_ts: params.thread_ts }),
          ...(params.reply_broadcast === undefined ? {} : { reply_broadcast: params.reply_broadcast }),
          ...(params.unfurl_links === undefined ? {} : { unfurl_links: params.unfurl_links }),
          ...(params.unfurl_media === undefined ? {} : { unfurl_media: params.unfurl_media }),
        }).pipe(Effect.provide(client), Effect.provideService(HttpClient.HttpClient, http), slackFailures);
        return { channel: sent.channel, ts: sent.ts };
      }),

      subscribe_thread: Effect.fn("Tools.subscribe_thread")(function* (params) {
        const principal = yield* CurrentPrincipal;
        const client = yield* asPrincipal(principal);
        // The thread must be visible to the token; Slack answers thread_not_found otherwise.
        yield* Conversations.replies({ channel: params.channel, ts: params.thread_ts, limit: 1 }).pipe(
          Effect.provide(client),
          Effect.provideService(HttpClient.HttpClient, http),
          slackFailures,
        );
        const subscription = yield* subscriptions
          .subscribe(
            principal,
            { _tag: "Thread", channel: params.channel, threadTs: params.thread_ts },
            { includeOwn: params.include_own === true },
          )
          .pipe(
            Effect.catchTag("SubscriptionRejected", (error) =>
              Effect.fail(new ToolFailure({ message: error.message, code: error.reason })),
            ),
          );
        return { subscription_id: subscription.id, resource_uri: subscription.uri, expires_at: subscription.expiresAt };
      }),

      unsubscribe: Effect.fn("Tools.unsubscribe")(function* (params) {
        const principal = yield* CurrentPrincipal;
        yield* subscriptions
          .unsubscribe(principal, params.subscription_id)
          .pipe(
            Effect.catchTag("SubscriptionNotFound", (error) =>
              Effect.fail(new ToolFailure({ message: error.message, code: "subscription_not_found" })),
            ),
          );
      }),
    });
  }),
);
