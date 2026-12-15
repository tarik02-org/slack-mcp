/** HTTP routes besides MCP: health, webhook secret claims, and the hosted-mode endpoints still to come. */
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { Webhooks } from "../webhook/Webhooks.ts";

const notYet = HttpServerResponse.jsonUnsafe(
  { error: "not_implemented", message: "hosted mode is not available yet" },
  { status: 501 },
);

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
    StorageError: () => Effect.succeed(HttpServerResponse.text("try again later\n", { status: 503 })),
  }),
);

export const RoutesLive = Layer.mergeAll(
  HttpRouter.add("GET", "/healthz", HttpServerResponse.text("ok")),
  HttpRouter.add("GET", "/webhooks/:id/secret", claimSecret),
  // TODO(hosted): Better Auth's handler, OAuth metadata, and the Slack OAuth callback.
  HttpRouter.add("GET", "/.well-known/oauth-protected-resource", notYet),
  HttpRouter.add("GET", "/oauth/slack/callback", notYet),
  // TODO(hosted): Events API over HTTP — signature check (Signing.verifySlackRequest), url_verification, EventSource.
  HttpRouter.add("POST", "/slack/events/:appId", notYet),
);
