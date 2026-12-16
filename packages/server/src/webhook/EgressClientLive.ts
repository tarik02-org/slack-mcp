/**
 * Webhook egress over Effect's undici HttpClient. The dispatcher's `connect.lookup` resolves with
 * Effect `Dns` and hands the socket only addresses the policy admits, so the check and the
 * connection see the same answer (no DNS rebinding). IP-literal URLs skip lookup; `check` covers them.
 */
import * as NodeDns from "@effect/platform-node/NodeDns";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Dns from "effect/net/Dns";
import * as NetAddress from "effect/net/NetAddress";
import * as Stream from "effect/Stream";

import { ServerConfig } from "@slack-mcp/core/config/ServerConfig";
import { admits, decide, parseAddress } from "@slack-mcp/core/webhook/egress";
import { EgressBlocked, EgressClient, EgressUnreachable } from "@slack-mcp/core/webhook/EgressClient";

const timeout = Duration.seconds(10);

const familyOf = (address: string) => (address.includes(":") ? 6 : 4);

const findBlocked = (error: unknown): EgressBlocked | undefined => {
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current !== undefined && current !== null; depth++) {
    if (current instanceof EgressBlocked) {
      return current;
    }
    if (typeof current === "object" && "reason" in current && current.reason !== undefined) {
      current = current.reason;
    } else if (typeof current === "object" && "cause" in current && current.cause !== undefined) {
      current = current.cause;
    } else {
      return undefined;
    }
  }
  return undefined;
};

export const makeEgressClient = Effect.fn("makeEgressClient")(function* () {
  const rules = (yield* ServerConfig).webhooks.egress.allow;
  const dns = yield* Dns.Dns;
  const context = yield* Effect.context();

  const resolve = (hostname: string) =>
    dns.lookup(hostname).pipe(
      Effect.map((addresses) => addresses.map(NetAddress.formatIp)),
      Effect.mapError((cause) => new EgressUnreachable({ message: `cannot resolve ${hostname}`, cause })),
    );

  const dispatcher = yield* NodeHttpClient.makeDispatcherOptions({
    connect: {
      timeout: Duration.toMillis(timeout),
      lookup: (hostname, options, callback) => {
        const admitted = resolve(hostname).pipe(
          Effect.map((addresses) => addresses.filter((address) => admits(hostname, address, rules))),
        );
        Effect.runCallbackWith(context)(admitted, {
          onExit: (exit) => {
            if (Exit.isFailure(exit)) {
              const error = Cause.squash(exit.cause);
              callback(
                error instanceof Error
                  ? error
                  : new EgressUnreachable({ message: `cannot resolve ${hostname}`, cause: error }),
                [],
              );
              return;
            }
            const allowed = exit.value;
            const [first] = allowed;
            if (first === undefined) {
              callback(
                new EgressBlocked({
                  message: `no address of ${hostname} is admitted by the egress policy`,
                  reason: "BlockedAddress",
                }),
                [],
              );
            } else if (options.all === true) {
              callback(
                null,
                allowed.map((address) => ({ address, family: familyOf(address) })),
              );
            } else {
              callback(null, first, familyOf(first));
            }
          },
        });
      },
    },
  });
  // Effect's HttpClient follows no redirects unless asked, so a 3xx cannot leave the checked host.
  const client = yield* NodeHttpClient.makeUndici.pipe(Effect.provideService(NodeHttpClient.Dispatcher, dispatcher));

  /** Refuses `url` unless some address of its host is admitted for its scheme. */
  const check = Effect.fn("EgressClient.check")(function* (raw: string) {
    if (!URL.canParse(raw)) {
      return yield* new EgressBlocked({ message: "the webhook URL is not a URL", reason: "InvalidUrl" });
    }
    const url = new URL(raw);
    const hostname = url.hostname.replace(/^\[|\]$/g, "");
    const addresses = parseAddress(hostname) === undefined ? yield* resolve(hostname) : [hostname];
    const decisions = addresses.map((address) => decide(url, address, rules));
    const denied = decisions.find((decision) => decision._tag === "Denied");
    if (!decisions.some((decision) => decision._tag === "Allowed")) {
      return yield* new EgressBlocked({
        message: `webhook target refused by the egress policy (${url.host})`,
        reason: denied?._tag === "Denied" ? denied.reason : "InvalidAddress",
      });
    }
    return undefined;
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
      Effect.flatMap((response) => Effect.as(Stream.runDrain(response.stream), response.status)),
      Effect.timeout(timeout),
      Effect.mapError(
        (cause) => findBlocked(cause) ?? new EgressUnreachable({ message: `cannot reach ${new URL(url).host}`, cause }),
      ),
    );
  });

  return EgressClient.of({ check, post });
});

export const EgressClientLive = Layer.effect(EgressClient, makeEgressClient()).pipe(Layer.provide(NodeDns.layer));
