/** What the generator emits, and where it corrects the SDK's declarations. */

/**
 * Web API methods to emit. The generator walks every method the SDK declares; `"all"` emits them
 * all. Start narrow: each method pulls its response types into `schemas.ts`.
 */
export const methods: ReadonlyArray<string> | "all" = [
  "apps.connections.open",
  "apps.event.authorizations.list",
  "auth.test",
  "canvases.create",
  "canvases.edit",
  "canvases.getContent",
  "chat.delete",
  "chat.getPermalink",
  "chat.postMessage",
  "chat.scheduleMessage",
  "chat.update",
  "conversations.create",
  "conversations.history",
  "conversations.info",
  "conversations.invite",
  "conversations.list",
  "conversations.members",
  "conversations.open",
  "conversations.replies",
  "emoji.list",
  "files.completeUploadExternal",
  "files.getUploadURLExternal",
  "files.info",
  "oauth.v2.access",
  "reactions.add",
  "reactions.get",
  "reactions.remove",
  "search.files",
  "search.messages",
  "slackLists.create",
  "slackLists.items.create",
  "slackLists.items.list",
  "slackLists.items.update",
  "slackLists.update",
  "users.conversations",
  "users.info",
  "users.list",
  "users.profile.get",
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
  "chat.update": ["channel", "ts"],
  "chat.delete": ["channel", "ts"],
  "chat.scheduleMessage": ["channel", "scheduled_message_id", "post_at"],
  "conversations.history": ["messages"],
  "conversations.list": ["channels"],
  "canvases.create": ["canvas_id"],
  "files.getUploadURLExternal": ["upload_url", "file_id"],
  "files.info": ["file"],
  "users.profile.get": ["profile"],
  "conversations.create": ["channel"],
  "conversations.open": ["channel"],
  "conversations.members": ["members"],
  "users.conversations": ["channels"],
  "emoji.list": ["emoji"],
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
  "cells",
  "fields",
  "list_metadata",
  "schema",
  "description_blocks",
  "initial_fields",
  "blocks",
  "bot_profile",
  "db_message",
  "previous",
  "previous_2",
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
