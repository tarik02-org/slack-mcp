import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";

/** Workspace members by handle, per user token, for mention rewriting. */
export class MemberDirectory extends Context.Service<
  MemberDirectory,
  {
    /** Handle → member ids; empty when Slack cannot be asked (mentions then stay as written). */
    readonly forToken: (userToken: Redacted.Redacted) => Effect.Effect<ReadonlyMap<string, ReadonlySet<string>>>;
  }
>()("@slack-mcp/server/MemberDirectory") {}
