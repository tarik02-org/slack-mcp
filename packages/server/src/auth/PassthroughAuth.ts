import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";

import type { PassthroughRejection } from "./error.ts";
import type { Principal } from "./principal.ts";

export interface PassthroughRequest {
  readonly userToken: Redacted.Redacted;
  readonly appToken: Redacted.Redacted | undefined;
  /** The client's address, for the per-IP limit; `undefined` when the server cannot tell. */
  readonly clientAddress: string | undefined;
}

/** Admits clients that bring their own Slack tokens. */
export class PassthroughAuth extends Context.Service<
  PassthroughAuth,
  {
    readonly authenticate: (request: PassthroughRequest) => Effect.Effect<Principal, PassthroughRejection>;
  }
>()("@slack-mcp/server/PassthroughAuth") {}
