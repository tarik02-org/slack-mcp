/** `slack://subscriptions/{id}`: a subscription's buffered events, readable only by its owner. */
import * as McpServer from "effect/ai/McpServer";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { CurrentPrincipal } from "../auth/principal.ts";
import { encodeSubscriptionEventsJson } from "../subscriptions/schema.ts";
import { Subscriptions } from "../subscriptions/Subscriptions.ts";

export const SubscriptionResource = Layer.unwrap(
  Effect.gen(function* () {
    const subscriptions = yield* Subscriptions;
    return McpServer.resource`slack://subscriptions/${Schema.String}`({
      name: "Slack subscription events",
      description: "Events of a subscription since the previous read, as JSON. Reading extends its lifetime.",
      mimeType: "application/json",
      content: (_uri, id) =>
        Effect.gen(function* () {
          const principal = yield* CurrentPrincipal;
          return yield* encodeSubscriptionEventsJson(yield* subscriptions.read(principal, id));
        }),
    });
  }),
);
