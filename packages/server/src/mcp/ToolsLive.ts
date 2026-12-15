import * as Credential from "@slack-mcp/slack/credential";
import { SlackClientLive } from "@slack-mcp/slack/client-live";
import * as Chat from "@slack-mcp/slack/web/chat";
import * as Conversations from "@slack-mcp/slack/web/conversations";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Match from "effect/Match";

import { attribute } from "../attribution/footer.ts";
import { CurrentPrincipal, ownerKey } from "../auth/principal.ts";
import type { Principal } from "../auth/principal.ts";
import { ServerConfig } from "../config/ServerConfig.ts";
import type { Target } from "../events/subscription.ts";
import { MemberDirectory } from "../mentions/MemberDirectory.ts";
import { rewriteMentions } from "../mentions/rewrite.ts";
import { Subscriptions } from "../subscriptions/Subscriptions.ts";
import { Webhooks } from "../webhook/Webhooks.ts";
import { slackFailures } from "./failure.ts";
import type { SlackCallError } from "./failure.ts";
import { SlackTools, ToolFailure } from "./tools.ts";

/** Storage and encryption failures reach the model as one generic failure; the log has the operation. */
const internal = <A, R>(
  effect: Effect.Effect<
    A,
    ToolFailure | { readonly _tag: "StorageError" | "EncryptionUnavailable"; readonly message: string },
    R
  >,
) =>
  effect.pipe(
    Effect.catchIf(
      (error): error is { readonly _tag: "StorageError" | "EncryptionUnavailable"; readonly message: string } =>
        error._tag === "StorageError" || error._tag === "EncryptionUnavailable",
      (error) =>
        Effect.logError("tool failed on the server").pipe(
          Effect.annotateLogs({ error: error._tag }),
          Effect.andThen(
            Effect.fail(new ToolFailure({ message: "the server could not complete this", code: "internal" })),
          ),
        ),
    ),
  );

const notFound = (error: { readonly message: string }) =>
  Effect.fail(new ToolFailure({ message: error.message, code: "not_found" }));

const missing = (field: string) =>
  Effect.fail(new ToolFailure({ message: `${field} is required for this target`, code: "invalid_arguments" }));

export const ToolsLive = SlackTools.toLayer(
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    const http = yield* HttpClient.HttpClient;
    const subscriptions = yield* Subscriptions;
    const webhooks = yield* Webhooks;
    const members = yield* MemberDirectory;

    const userTokenOf = Effect.fnUntraced(function* (principal: Principal) {
      if (principal._tag === "HostedUser") {
        // TODO(hosted): decrypt the user's stored token.
        return yield* new ToolFailure({ message: "hosted mode is not available yet", code: "hosted_unavailable" });
      }
      return principal.userToken;
    });

    /** Runs a Slack call with the principal's user token. */
    const asPrincipal = Effect.fnUntraced(function* (principal: Principal) {
      return SlackClientLive({
        credential: Credential.Credential.UserToken({ token: yield* userTokenOf(principal) }),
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
        const text =
          params.text?.includes("@") === true
            ? rewriteMentions(params.text, yield* members.forToken(yield* userTokenOf(principal)))
            : params.text;
        const message = yield* attribute({ text, blocks: params.blocks }, policy, appName).pipe(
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

      subscribe: Effect.fn("Tools.subscribe")(function* (params) {
        const principal = yield* CurrentPrincipal;
        const client = yield* asPrincipal(principal);
        const visible = <A, R>(call: Effect.Effect<A, SlackCallError, R>) =>
          call.pipe(Effect.provide(client), Effect.provideService(HttpClient.HttpClient, http), slackFailures);

        const target: Target = yield* Match.value(params.target).pipe(
          Match.when("thread", () =>
            params.channel === undefined || params.thread_ts === undefined
              ? missing("channel and thread_ts")
              : // The thread must be visible to the token; Slack answers thread_not_found otherwise.
                visible(Conversations.replies({ channel: params.channel, ts: params.thread_ts, limit: 1 })).pipe(
                  Effect.as<Target>({ _tag: "Thread", channel: params.channel, threadTs: params.thread_ts }),
                ),
          ),
          Match.when("channel", () =>
            params.channel === undefined
              ? missing("channel")
              : visible(Conversations.info({ channel: params.channel })).pipe(
                  Effect.as<Target>({ _tag: "Channel", channel: params.channel }),
                ),
          ),
          Match.when("mentions", () => Effect.succeed<Target>({ _tag: "Mentions" })),
          Match.when("direct_messages", () => Effect.succeed<Target>({ _tag: "DirectMessages" })),
          Match.when("addressed_to_me", () => Effect.succeed<Target>({ _tag: "AddressedToMe" })),
          Match.exhaustive,
        );

        return yield* subscriptions
          .subscribe(principal, {
            target,
            filters: { includeOwn: params.include_own === true },
            sinks: { mcp: params.notify !== false, webhookId: params.webhook_id ?? null },
            ttlMinutes: params.ttl_minutes,
          })
          .pipe(
            Effect.catchTag("SubscriptionRejected", (error) =>
              Effect.fail(new ToolFailure({ message: error.message, code: error.reason })),
            ),
          );
      }, internal),

      list_subscriptions: Effect.fn("Tools.list_subscriptions")(function* () {
        return { subscriptions: yield* subscriptions.list(yield* CurrentPrincipal) };
      }),

      unsubscribe: Effect.fn("Tools.unsubscribe")(function* (params) {
        yield* subscriptions
          .unsubscribe(yield* CurrentPrincipal, params.subscription_id)
          .pipe(Effect.catchTag("SubscriptionNotFound", notFound));
      }),

      webhooks_create: Effect.fn("Tools.webhooks_create")(function* (params) {
        const principal = yield* CurrentPrincipal;
        const created = yield* webhooks
          .create(ownerKey(principal), {
            url: params.url,
            format: params.format === "github" ? "GitHub" : "StandardWebhooks",
          })
          .pipe(
            Effect.catchTag("WebhookRejected", (error) =>
              Effect.fail(new ToolFailure({ message: error.message, code: error.reason })),
            ),
          );
        return {
          webhook: created.webhook,
          secret_claim_url: created.secret.claimUrl,
          claim_expires_at: created.secret.expiresAt,
          delivery:
            principal._tag === "Passthrough"
              ? "Events reach this webhook while a session of yours with an app token is connected; hosted sign-in delivers always."
              : "Events reach this webhook whenever they happen.",
        };
      }, internal),

      webhooks_list: Effect.fn("Tools.webhooks_list")(function* () {
        return { webhooks: yield* webhooks.list(ownerKey(yield* CurrentPrincipal)) };
      }, internal),

      webhooks_delete: Effect.fn("Tools.webhooks_delete")(function* (params) {
        yield* webhooks
          .remove(ownerKey(yield* CurrentPrincipal), params.webhook_id)
          .pipe(Effect.catchTag("WebhookNotFound", notFound));
      }, internal),

      webhooks_test: Effect.fn("Tools.webhooks_test")(function* (params) {
        yield* webhooks
          .test(ownerKey(yield* CurrentPrincipal), params.webhook_id)
          .pipe(Effect.catchTag("WebhookNotFound", notFound));
      }, internal),

      webhooks_deliveries: Effect.fn("Tools.webhooks_deliveries")(function* (params) {
        const deliveries = yield* webhooks
          .deliveries(ownerKey(yield* CurrentPrincipal), params.webhook_id, params.limit ?? 20)
          .pipe(Effect.catchTag("WebhookNotFound", notFound));
        return { deliveries: deliveries.map(({ delivery, log }) => ({ delivery, attempts: log })) };
      }, internal),

      webhooks_rotate_secret: Effect.fn("Tools.webhooks_rotate_secret")(function* (params) {
        const claim = yield* webhooks
          .rotateSecret(ownerKey(yield* CurrentPrincipal), params.webhook_id)
          .pipe(Effect.catchTag("WebhookNotFound", notFound));
        return { secret_claim_url: claim.claimUrl, claim_expires_at: claim.expiresAt };
      }, internal),
    });
  }),
);
