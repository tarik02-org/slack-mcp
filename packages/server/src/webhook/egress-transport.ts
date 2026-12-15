/**
 * Platform seam: name resolution and an HTTP request pinned to one address. Effect's HttpClient
 * resolves names itself at connect time, so it cannot guarantee the connection goes to the address
 * the egress policy checked; undici's `connect.lookup` can.
 */
import { lookup } from "node:dns/promises";
import type { LookupAddress, LookupOptions } from "node:dns";

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Agent, request } from "undici";

type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | Array<LookupAddress>,
  family?: number,
) => void;

export class TransportFailed extends Schema.TaggedError<TransportFailed, { readonly brand: unique symbol }>()(
  "TransportFailed",
  { message: Schema.String, stage: Schema.Literals(["Resolve", "Connect"]) },
) {}

/** Every address `hostname` resolves to. */
export const resolveAddresses = (hostname: string) =>
  Effect.tryPromise({
    try: () => lookup(hostname, { all: true, verbatim: true }),
    catch: () => new TransportFailed({ message: `cannot resolve ${hostname}`, stage: "Resolve" }),
  }).pipe(Effect.map((answers) => answers.map((answer) => answer.address)));

export interface PinnedPost {
  readonly url: URL;
  /** The checked address; TLS SNI and `Host` still use the URL's hostname. */
  readonly address: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly timeoutMillis: number;
}

/** POSTs `body` to `url` over a connection to `address`, following no redirects; answers the status. */
export const postPinned = (post: PinnedPost) =>
  Effect.tryPromise({
    try: async (signal) => {
      const family = post.address.includes(":") ? 6 : 4;
      const agent = new Agent({
        connect: {
          timeout: post.timeoutMillis,
          lookup: (_hostname: string, options: LookupOptions, callback: LookupCallback) =>
            options.all === true
              ? callback(null, [{ address: post.address, family }])
              : callback(null, post.address, family),
        },
      });
      try {
        const response = await request(post.url, {
          method: "POST",
          headers: post.headers,
          body: post.body,
          dispatcher: agent,
          signal,
          headersTimeout: post.timeoutMillis,
          bodyTimeout: post.timeoutMillis,
        });
        await response.body.dump();
        return response.statusCode;
      } finally {
        await agent.close();
      }
    },
    catch: () => new TransportFailed({ message: `cannot reach ${post.url.host}`, stage: "Connect" }),
  });
