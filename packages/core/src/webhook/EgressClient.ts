import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** The egress policy refuses the target. */
export class EgressBlocked extends Schema.TaggedError<EgressBlocked, { readonly brand: unique symbol }>()(
  "EgressBlocked",
  {
    message: Schema.String,
    reason: Schema.Literals(["InvalidUrl", "InsecureScheme", "BlockedAddress", "InvalidAddress"]),
  },
) {}

/** The target could not be resolved or reached. */
export class EgressUnreachable extends Schema.TaggedError<EgressUnreachable, { readonly brand: unique symbol }>()(
  "EgressUnreachable",
  { message: Schema.String, cause: Schema.optionalKey(Schema.Defect()) },
) {}

/** Outbound HTTP for webhooks, under the egress policy, pinned to the address it checked. */
export class EgressClient extends Context.Service<
  EgressClient,
  {
    /** Whether `url` may be called now (resolves its host). */
    readonly check: (url: string) => Effect.Effect<void, EgressBlocked | EgressUnreachable>;
    readonly post: (
      url: string,
      headers: Readonly<Record<string, string>>,
      body: string,
    ) => Effect.Effect<number, EgressBlocked | EgressUnreachable>;
  }
>()("@slack-mcp/server/EgressClient") {}
