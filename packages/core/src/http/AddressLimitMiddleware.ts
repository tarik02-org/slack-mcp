/**
 * Every route but health, metrics and Slack's event deliveries is limited per client address, so
 * sign-in and client registration, which carry no identity yet, cannot be flooded.
 */
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";

import { RequestLimits } from "../auth/RequestLimits.ts";
import { ServerConfig } from "../config/ServerConfig.ts";

const exempt = (path: string) => path === "/healthz" || path.startsWith("/slack/events/") || path === "/metrics";

/** The client's address: the configured proxy header (first `x-forwarded-for` entry), else the peer. */
export const clientAddress = (request: HttpServerRequest.HttpServerRequest, header: string | undefined) => {
  const forwarded = header === undefined ? undefined : request.headers[header.toLowerCase()];
  const fromHeader = forwarded?.split(",")[0]?.trim();
  return fromHeader !== undefined && fromHeader !== "" ? fromHeader : Option.getOrUndefined(request.remoteAddress);
};

export const AddressLimitMiddleware = HttpRouter.middleware(
  Effect.gen(function* () {
    const limits = yield* RequestLimits;
    const header = (yield* ServerConfig).server.clientAddressHeader;
    return (httpEffect) =>
      Effect.flatMap(Effect.service(HttpServerRequest.HttpServerRequest), (request) => {
        const address = clientAddress(request, header);
        if (address === undefined || exempt(new URL(request.url, "http://localhost").pathname)) {
          return httpEffect;
        }
        return limits.address(address).pipe(
          Effect.andThen(httpEffect),
          Effect.catchTag("TooManyRequests", (error) =>
            Effect.succeed(
              HttpServerResponse.jsonUnsafe(
                { error: "too_many_requests", message: error.message },
                {
                  status: 429,
                  headers: { "retry-after": `${Math.max(1, Math.ceil(error.retryAfterMillis / 1000))}` },
                },
              ),
            ),
          ),
        );
      });
  }),
  { global: true },
);
