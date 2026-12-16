import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";

import type { EventCallback } from "./event.ts";

/**
 * Which users of an app may see an event. Slack lists one installation in `authorizations`;
 * `apps.event.authorizations.list` gives all of them for the event's context.
 */
export class EventAuthorizations extends Context.Service<
  EventAuthorizations,
  {
    /**
     * The authorized user ids among `candidates`. Looks the context up only when a candidate is not
     * in the listed authorizations; a failed lookup authorizes only the listed ones.
     */
    readonly authorizedAmong: (
      appToken: Redacted.Redacted,
      callback: EventCallback,
      candidates: ReadonlySet<string>,
    ) => Effect.Effect<ReadonlySet<string>>;
  }
>()("@slack-mcp/server/EventAuthorizations") {}
