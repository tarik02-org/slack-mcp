/** Slack Lists: read (metadata and records), create, rename or retitle, and add or edit records. */
import * as Files from "@slack-mcp/slack/web/files";
import * as SlackLists from "@slack-mcp/slack/web/slack-lists";
import * as SlackListsItems from "@slack-mcp/slack/web/slack-lists-items";
import { SlackListsItemsCreateResponse, SlackListsItemsListResponse } from "@slack-mcp/slack/web/schemas";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { CurrentPrincipal } from "../../auth/principal.ts";
import { asJson } from "./common.ts";
import { ToolFailure } from "./failure.ts";
import { SlackCalls } from "./SlackCalls.ts";

const dependencies = [CurrentPrincipal];
const ListId = Schema.String.annotate({ description: "List id (F…)." });
const Cells = Schema.Array(Schema.JsonObject).annotate({
  description:
    "Slack List cells: `{column_id, row_id?, text | rich_text | user | date | select | number | checkbox | …}` as in Slack's slackLists API.",
});

export const ReadList = Tool.make("read_list", {
  description: "A Slack List: its metadata and columns (files.info) and a page of its records.",
  parameters: Schema.Struct({
    list_id: ListId,
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 }))),
    cursor: Schema.optionalKey(Schema.String),
    archived: Schema.optionalKey(Schema.Boolean.annotate({ description: "Archived records instead of live ones." })),
  }),
  success: Schema.Struct({ list: Schema.Json, records: Schema.Json }),
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, true);

export const CreateList = Tool.make("create_list", {
  description: "Create a Slack List, optionally with columns or as a copy of another list.",
  parameters: Schema.Struct({
    name: Schema.String,
    columns: Schema.optionalKey(
      Schema.Array(Schema.JsonObject).annotate({
        description: "Column definitions `{key, name, type, is_primary_column?, options?}`.",
      }),
    ),
    copy_from_list_id: Schema.optionalKey(Schema.String),
    todo_mode: Schema.optionalKey(Schema.Boolean.annotate({ description: "Add completion, assignee, due columns." })),
  }),
  success: Schema.Struct({ list_id: Schema.String }),
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, false);

export const UpdateList = Tool.make("update_list", {
  description: "Rename a Slack List or switch its to-do mode.",
  parameters: Schema.Struct({
    list_id: ListId,
    name: Schema.optionalKey(Schema.String),
    todo_mode: Schema.optionalKey(Schema.Boolean),
  }),
  failure: ToolFailure,
  dependencies,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Idempotent, true);

export const AddListRecord = Tool.make("add_list_record", {
  description: "Add a record (row) to a Slack List, optionally as a subtask of another record.",
  parameters: Schema.Struct({
    list_id: ListId,
    fields: Cells,
    parent_record_id: Schema.optionalKey(Schema.String),
  }),
  success: Schema.Struct({ record: Schema.Json }),
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, false);

export const UpdateListRecord = Tool.make("update_list_record", {
  description: "Change cells of records in a Slack List; each cell names its `row_id` and `column_id`.",
  parameters: Schema.Struct({ list_id: ListId, cells: Cells }),
  failure: ToolFailure,
  dependencies,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Idempotent, true);

export const ListTools = Toolkit.make(ReadList, CreateList, UpdateList, AddListRecord, UpdateListRecord);

const recordsJson = asJson(SlackListsItemsListResponse);
const recordJson = asJson(SlackListsItemsCreateResponse);

export const ListToolsLive = ListTools.toLayer(
  Effect.gen(function* () {
    const slack = yield* SlackCalls;

    return ListTools.of({
      read_list: Effect.fn("Tools.read_list")(function* (params) {
        const principal = yield* CurrentPrincipal;
        const info = yield* slack.run(principal, Files.info({ file: params.list_id }));
        const records = yield* slack.run(
          principal,
          SlackListsItems.list({
            list_id: params.list_id,
            limit: params.limit ?? 100,
            ...(params.cursor === undefined ? {} : { cursor: params.cursor }),
            ...(params.archived === undefined ? {} : { archived: params.archived }),
          }),
        );
        return { list: info.file, records: (yield* recordsJson(records)).items ?? [] };
      }),

      create_list: Effect.fn("Tools.create_list")(function* (params) {
        const created = yield* slack.run(
          yield* CurrentPrincipal,
          SlackLists.create({
            name: params.name,
            ...(params.columns === undefined ? {} : { schema: params.columns }),
            ...(params.copy_from_list_id === undefined ? {} : { copy_from_list_id: params.copy_from_list_id }),
            ...(params.todo_mode === undefined ? {} : { todo_mode: params.todo_mode }),
          }),
        );
        return { list_id: created.list_id ?? "" };
      }),

      update_list: Effect.fn("Tools.update_list")(function* (params) {
        yield* slack.run(
          yield* CurrentPrincipal,
          SlackLists.update({
            id: params.list_id,
            ...(params.name === undefined ? {} : { name: params.name }),
            ...(params.todo_mode === undefined ? {} : { todo_mode: params.todo_mode }),
          }),
        );
      }),

      add_list_record: Effect.fn("Tools.add_list_record")(function* (params) {
        const created = yield* slack.run(
          yield* CurrentPrincipal,
          SlackListsItems.create({
            list_id: params.list_id,
            initial_fields: params.fields,
            ...(params.parent_record_id === undefined ? {} : { parent_item_id: params.parent_record_id }),
          }),
        );
        return { record: (yield* recordJson(created)).item ?? null };
      }),

      update_list_record: Effect.fn("Tools.update_list_record")(function* (params) {
        yield* slack.run(
          yield* CurrentPrincipal,
          SlackListsItems.update({ list_id: params.list_id, cells: params.cells }),
        );
      }),
    });
  }),
);
