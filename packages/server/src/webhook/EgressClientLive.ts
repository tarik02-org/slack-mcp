import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ServerConfig } from "../config/ServerConfig.ts";
import { decide, parseAddress } from "./egress.ts";
import { postPinned, resolveAddresses } from "./egress-transport.ts";
import { EgressBlocked, EgressClient, EgressUnreachable } from "./EgressClient.ts";

const timeoutMillis = 10_000;

export const makeEgressClient = Effect.fn("makeEgressClient")(function* () {
  const rules = (yield* ServerConfig).webhooks.egress.allow;

  /** The first address of `url`'s host the policy allows. */
  const target = Effect.fn("EgressClient.target")(function* (raw: string) {
    if (!URL.canParse(raw)) {
      return yield* new EgressBlocked({ message: "the webhook URL is not a URL", reason: "InvalidUrl" });
    }
    const url = new URL(raw);
    const hostname = url.hostname.replace(/^\[|\]$/g, "");
    const addresses =
      parseAddress(hostname) === undefined
        ? yield* resolveAddresses(hostname).pipe(
            Effect.catchTag("TransportFailed", (error) =>
              Effect.fail(new EgressUnreachable({ message: error.message })),
            ),
          )
        : [hostname];
    const decisions = addresses.map((address) => ({ address, decision: decide(url, address, rules) }));
    const allowed = decisions.find((entry) => entry.decision._tag === "Allowed");
    if (allowed !== undefined) {
      return { url, address: allowed.address };
    }
    const denied = decisions.find((entry) => entry.decision._tag === "Denied")?.decision;
    return yield* new EgressBlocked({
      message: `webhook target refused by the egress policy (${url.host})`,
      reason: denied?._tag === "Denied" ? denied.reason : "InvalidAddress",
    });
  });

  const check = (url: string) => Effect.asVoid(target(url));

  const post = Effect.fn("EgressClient.post")(function* (
    url: string,
    headers: Readonly<Record<string, string>>,
    body: string,
  ) {
    const pinned = yield* target(url);
    return yield* postPinned({ ...pinned, headers, body, timeoutMillis }).pipe(
      Effect.catchTag("TransportFailed", (error) => Effect.fail(new EgressUnreachable({ message: error.message }))),
    );
  });

  return EgressClient.of({ check, post });
});

export const EgressClientLive = Layer.effect(EgressClient, makeEgressClient());
