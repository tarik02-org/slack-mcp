/**
 * Webhook egress with `fetch`: Workers cannot resolve a host before connecting, so the policy checks
 * the URL (`decideUrl`) and Cloudflare's network keeps private ranges out of reach. No redirects.
 */
import { ServerConfig } from "@slack-mcp/core/config/ServerConfig";
import { decideUrl } from "@slack-mcp/core/webhook/egress";
import { EgressBlocked, EgressClient, EgressUnreachable } from "@slack-mcp/core/webhook/EgressClient";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

const timeout = Duration.seconds(10);

export const EgressClientFetch = Layer.effect(
  EgressClient,
  Effect.gen(function* () {
    const rules = (yield* ServerConfig).webhooks.egress.allow;
    const client = yield* HttpClient.HttpClient;

    const check = Effect.fn("EgressClient.check")(function* (raw: string) {
      if (!URL.canParse(raw)) {
        return yield* new EgressBlocked({ message: "the webhook URL is not a URL", reason: "InvalidUrl" });
      }
      const url = new URL(raw);
      const decision = decideUrl(url, rules);
      if (decision._tag === "Denied") {
        return yield* new EgressBlocked({
          message: `webhook target refused by the egress policy (${url.host})`,
          reason: decision.reason,
        });
      }
      return url;
    });

    const post = Effect.fn("EgressClient.post")(function* (
      url: string,
      headers: Readonly<Record<string, string>>,
      body: string,
    ) {
      yield* check(url);
      const request = HttpClientRequest.post(url).pipe(
        HttpClientRequest.setHeaders(headers),
        HttpClientRequest.bodyText(body, headers["content-type"]),
      );
      return yield* client.execute(request).pipe(
        Effect.flatMap((response) =>
          Stream.runDrain(response.stream).pipe(
            // A 204 (or any empty answer) has no body to drain.
            Effect.catchIf(
              (error) => error.reason._tag === "EmptyBodyError",
              () => Effect.void,
            ),
            Effect.as(response.status),
          ),
        ),
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
        Effect.timeout(timeout),
        Effect.mapError((cause) => new EgressUnreachable({ message: `cannot reach ${new URL(url).host}`, cause })),
      );
    });

    return EgressClient.of({ check, post });
  }),
);
