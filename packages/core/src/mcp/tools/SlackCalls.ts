import type { SlackOpContext } from "@distilled.cloud/slack/Protocol";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";

import type { Principal } from "../../auth/principal.ts";
import type { SlackCallError, ToolFailure } from "./failure.ts";

/** Runs Slack Web API calls as a principal, with failures the model can read. */
export class SlackCalls extends Context.Service<
  SlackCalls,
  {
    readonly run: <A>(
      principal: Principal,
      call: Effect.Effect<A, SlackCallError, SlackOpContext>,
    ) => Effect.Effect<A, ToolFailure>;
    readonly userToken: (principal: Principal) => Effect.Effect<Redacted.Redacted, ToolFailure>;
  }
>()("@slack-mcp/server/SlackCalls") {}
