/** What the generator emits, and where it corrects the SDK's declarations. */

/**
 * Web API methods to emit. The generator walks every method the SDK declares; `"all"` emits them
 * all. Start narrow: each method pulls its response types into `schemas.ts`.
 */
export const methods: ReadonlyArray<string> | "all" = [
  "apps.connections.open",
  "apps.event.authorizations.list",
  "auth.test",
  "chat.postMessage",
  "conversations.info",
  "conversations.replies",
  "oauth.v2.access",
  "users.info",
  "users.list",
];

/** Fields Slack always sends on success, although the SDK marks every response field optional. */
export const required: Readonly<Record<string, ReadonlyArray<string>>> = {
  "apps.connections.open": ["url"],
  "auth.test": ["url", "team", "user", "team_id", "user_id"],
  "apps.event.authorizations.list": ["authorizations"],
  "chat.postMessage": ["channel", "ts"],
  "conversations.info": ["channel"],
  "users.info": ["user"],
  "users.list": ["members"],
  "conversations.replies": ["messages"],
};

/**
 * SDK types emitted as opaque JSON. Block Kit and attachments are passed through to Slack as the
 * caller wrote them (Slack validates them), and the SDK's sample-derived response shapes of rich
 * content are too loose to decode strictly.
 */
export const opaque: ReadonlySet<string> = new Set<string>();

/** Fields, at any depth, whose values are opaque JSON for the same reasons. */
export const opaqueFields: ReadonlySet<string> = new Set([
  "assistant_app_thread",
  "attachments",
  "blocks",
  "bot_profile",
  "file",
  "files",
  "metadata",
  "reactions",
  "room",
  "root",
  "unfurls",
  "user_profile",
]);

/** Request fields the transport supplies itself. */
export const droppedPayloadFields: ReadonlySet<string> = new Set(["token"]);
