/** HTTP routes besides MCP and hosted sign-in: health, webhook secret claims, and the Events API. */
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { featuresOf } from "../config/schema.ts";
import { ServerConfig } from "../config/ServerConfig.ts";
import { Background } from "../Background.ts";
import { Subscriptions } from "../subscriptions/Subscriptions.ts";
import { verifySlackRequest } from "../signing/hmac.ts";
import { Webhooks } from "../webhook/Webhooks.ts";

const ClaimParams = Schema.Struct({ id: Schema.String, claim: Schema.String });

/** Shows a webhook secret once. The response must not be cached anywhere. */
const claimSecret = Effect.gen(function* () {
  const webhooks = yield* Webhooks;
  const params = yield* HttpRouter.schemaParams(ClaimParams);
  const secret = yield* webhooks.claim(params.id, params.claim);
  return HttpServerResponse.text(`${Redacted.value(secret)}\n`, {
    headers: { "cache-control": "no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" },
  });
}).pipe(
  Effect.catchTags({
    SchemaError: () => Effect.succeed(HttpServerResponse.text("missing claim\n", { status: 400 })),
    ClaimInvalid: (error) => Effect.succeed(HttpServerResponse.text(`${error.message}\n`, { status: 410 })),
    StorageError: (error) =>
      Effect.logError("could not claim a webhook secret", Cause.fail(error)).pipe(
        Effect.as(HttpServerResponse.text("try again later\n", { status: 503 })),
      ),
  }),
);

const UrlVerification = Schema.Struct({ type: Schema.Literal("url_verification"), challenge: Schema.String });
const decodeBody = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));
const decodeUrlVerification = Schema.decodeUnknownOption(UrlVerification);
const AppParams = Schema.Struct({ appId: Schema.String });

/**
 * Slack's Events API over HTTP for apps configured with `events: { _tag: Http }`: the request
 * signature is checked (5-minute window), `url_verification` answered, and callbacks handed to the
 * app's feed. Slack retries what is not acknowledged within three seconds; dedupe drops repeats.
 */
const slackEvents = Effect.gen(function* () {
  const config = yield* ServerConfig;
  const subscriptions = yield* Subscriptions;
  const background = yield* Background;
  const request = yield* HttpServerRequest.HttpServerRequest;
  const { appId } = yield* HttpRouter.schemaPathParams(AppParams);
  const app = config.apps.find((candidate) => candidate.id === appId);
  if (app === undefined || app.events._tag !== "Http") {
    return HttpServerResponse.empty({ status: 404 });
  }
  const body = yield* request.text;
  const verified = yield* verifySlackRequest(
    app.events.signingSecret,
    {
      timestamp: request.headers["x-slack-request-timestamp"] ?? "",
      signature: request.headers["x-slack-signature"] ?? "",
      body,
    },
    Math.floor((yield* Clock.currentTimeMillis) / 1000),
  );
  if (!verified) {
    // Usually a wrong signing secret in the configuration, or a request that is not Slack's.
    yield* Effect.logWarning("Slack event request failed signature verification").pipe(Effect.annotateLogs({ appId }));
    return HttpServerResponse.empty({ status: 401 });
  }
  const payload = decodeBody(body);
  if (Option.isNone(payload)) {
    return HttpServerResponse.empty({ status: 400 });
  }
  const challenge = decodeUrlVerification(payload.value);
  if (Option.isSome(challenge)) {
    return HttpServerResponse.text(challenge.value.challenge);
  }
  // Acknowledged at once: Slack retries what takes longer than three seconds.
  yield* background.run(subscriptions.ingest(appId, payload.value));
  return HttpServerResponse.empty({ status: 200 });
}).pipe(
  Effect.catchTags({
    SchemaError: () => Effect.succeed(HttpServerResponse.empty({ status: 404 })),
    HttpServerError: (error) =>
      Effect.logWarning("could not read a Slack event request", Cause.fail(error)).pipe(
        Effect.as(HttpServerResponse.empty({ status: 400 })),
      ),
  }),
);

export const RoutesLive = Layer.unwrap(
  Effect.map(Effect.service(ServerConfig), (config) =>
    Layer.mergeAll(
      HttpRouter.add("GET", "/healthz", HttpServerResponse.text("ok")),
      HttpRouter.add("POST", "/slack/events/:appId", slackEvents),
      featuresOf(config).webhooks ? HttpRouter.add("GET", "/webhooks/:id/secret", claimSecret) : Layer.empty,
    ),
  ),
);
