import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import type { Principal } from "./principal.ts";

/** No usable Slack token for the principal (hosted user without an installation, or a token that cannot be opened). */
export class UserTokenUnavailable extends Schema.TaggedError<UserTokenUnavailable, { readonly brand: unique symbol }>()(
  "UserTokenUnavailable",
  { message: Schema.String, cause: Schema.optionalKey(Schema.Defect()) },
) {}

/** The Slack user token a principal acts with: the client's own, or the stored one of a hosted user. */
export class UserTokens extends Context.Service<
  UserTokens,
  {
    readonly forPrincipal: (principal: Principal) => Effect.Effect<Redacted.Redacted, UserTokenUnavailable>;
  }
>()("@slack-mcp/server/UserTokens") {}
