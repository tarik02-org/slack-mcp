/** HTTP routes besides MCP: health, and the hosted-mode endpoints still to come. */
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";

const notYet = HttpServerResponse.jsonUnsafe(
  { error: "not_implemented", message: "hosted mode is not available yet" },
  { status: 501 },
);

export const RoutesLive = Layer.mergeAll(
  HttpRouter.add("GET", "/healthz", HttpServerResponse.text("ok")),
  // TODO(hosted): Better Auth's handler, OAuth metadata, and the Slack OAuth callback.
  HttpRouter.add("GET", "/.well-known/oauth-protected-resource", notYet),
  HttpRouter.add("GET", "/oauth/slack/callback", notYet),
  // TODO(hosted): Events API over HTTP — signature check (Signing.verifySlackRequest), url_verification, EventSource.
  HttpRouter.add("POST", "/slack/events/:appId", notYet),
);
