/** What the tool modules share: the request's principal, message composition, and JSON results. */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { attribute } from "../../attribution/footer.ts";
import type { Principal } from "../../auth/principal.ts";
import type { AppConfig } from "../../config/schema.ts";
import type { Directory } from "../../mentions/MemberDirectory.ts";
import type { Preferences } from "../ClientPreferences.ts";
import { rewriteMentions } from "../../mentions/rewrite.ts";
import { failWithLog, ToolFailure } from "./failure.ts";

export const Blocks = Schema.Array(Schema.JsonObject);

/**
 * The footer for the principal's app (else passthrough's policy): the client's text where the policy
 * allows a client override, else the configured one.
 */
export const attributionOf = (config: AppConfig, principal: Principal, requested: string | undefined) => {
  const app = config.apps.find((candidate) => candidate.id === principal.identity.appId);
  const policy = app?.attribution ?? config.passthrough.attribution;
  return {
    policy: { footer: (policy.clientOverride === true ? requested : undefined) ?? policy.footer },
    appName: app?.name ?? principal.identity.appName ?? "Slack MCP",
  };
};

/** Text with uniquely resolvable `@handles` rewritten, and blocks ending in the attribution footer. */
export const compose = Effect.fn("Tools.compose")(function* (
  config: AppConfig,
  principal: Principal,
  directory: Effect.Effect<Directory>,
  preferences: Preferences,
  message: { readonly text: string | undefined; readonly blocks: ReadonlyArray<Schema.JsonObject> | undefined },
) {
  const text =
    message.text?.includes("@") === true ? rewriteMentions(message.text, (yield* directory).handles) : message.text;
  const { policy, appName } = attributionOf(config, principal, preferences.attribution);
  return yield* attribute({ text, blocks: message.blocks }, policy, appName).pipe(
    Effect.catchTag("MessageRejected", (error) =>
      Effect.fail(new ToolFailure({ message: error.message, code: error.reason })),
    ),
  );
});

/** `<@U…>` ids in message texts → display names, so the model can read who is mentioned. */
export const mentionNames = (texts: ReadonlyArray<string | undefined>, directory: Directory) => {
  const ids = new Set(
    texts.flatMap((text) => [...(text ?? "").matchAll(/<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g)].map((m) => m[1] ?? "")),
  );
  const names: Record<string, string> = {};
  for (const member of directory.members) {
    if (ids.has(member.id)) {
      names[member.id] = member.displayName !== "" ? member.displayName : member.realName || member.name;
    }
  }
  return names;
};

/** A Slack response as plain JSON for a tool result (its schema's encoding). */
export const asJson = <S extends Schema.Codec<unknown, Schema.Json>>(schema: S) => {
  const encode = Schema.encodeEffect(schema);
  return (value: S["Type"]) =>
    encode(value).pipe(
      Effect.catchTag(
        "SchemaError",
        failWithLog(new ToolFailure({ message: "Slack answered in an unexpected shape", code: "unexpected_response" })),
      ),
    );
};
