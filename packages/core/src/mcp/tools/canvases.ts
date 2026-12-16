/** Canvases: read as markdown, create, and edit by section. */
import * as Canvases from "@distilled.cloud/slack/canvases";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { CurrentPrincipal } from "../../auth/principal.ts";
import { ToolFailure } from "./failure.ts";
import { SlackCalls } from "./SlackCalls.ts";

const dependencies = [CurrentPrincipal];

export const ReadCanvas = Tool.make("read_canvas", {
  description: "A canvas's content, as markdown (default) or HTML.",
  parameters: Schema.Struct({
    canvas_id: Schema.String.annotate({ description: "Canvas id (F…)." }),
    format: Schema.optionalKey(Schema.Literals(["markdown", "html"])),
  }),
  success: Schema.Struct({ content: Schema.String }),
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, true);

export const CreateCanvas = Tool.make("create_canvas", {
  description: "Create a canvas from markdown; with `channel`, it becomes that channel's canvas tab.",
  parameters: Schema.Struct({
    title: Schema.optionalKey(Schema.String),
    markdown: Schema.String,
    channel: Schema.optionalKey(Schema.String),
  }),
  success: Schema.Struct({ canvas_id: Schema.String }),
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, false);

export const EditCanvas = Tool.make("edit_canvas", {
  description:
    "Edit a canvas: insert markdown at the start or end, before/after a section, replace a section (or the whole canvas without `section_id`), or delete a section.",
  parameters: Schema.Struct({
    canvas_id: Schema.String,
    changes: Schema.Array(
      Schema.Struct({
        operation: Schema.Literals([
          "insert_at_start",
          "insert_at_end",
          "insert_after",
          "insert_before",
          "replace",
          "delete",
        ]),
        section_id: Schema.optionalKey(Schema.String),
        markdown: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, false);

export const CanvasTools = Toolkit.make(ReadCanvas, CreateCanvas, EditCanvas);

export const CanvasToolsLive = CanvasTools.toLayer(
  Effect.gen(function* () {
    const slack = yield* SlackCalls;

    return CanvasTools.of({
      read_canvas: Effect.fn("Tools.read_canvas")(function* (params) {
        const answer = yield* slack.run(
          yield* CurrentPrincipal,
          Canvases.getContent({ canvas_id: params.canvas_id, content_type: params.format ?? "markdown" }),
        );
        return { content: answer.content };
      }),

      create_canvas: Effect.fn("Tools.create_canvas")(function* (params) {
        const answer = yield* slack.run(
          yield* CurrentPrincipal,
          Canvases.createCanvase({
            document_content: { type: "markdown", markdown: params.markdown },
            ...(params.title === undefined ? {} : { title: params.title }),
            ...(params.channel === undefined ? {} : { channel_id: params.channel }),
          }),
        );
        return { canvas_id: answer.canvas_id };
      }),

      edit_canvas: Effect.fn("Tools.edit_canvas")(function* (params) {
        yield* slack.run(
          yield* CurrentPrincipal,
          Canvases.editCanvase({
            canvas_id: params.canvas_id,
            changes: params.changes.map((change) => ({
              operation: change.operation,
              ...(change.section_id === undefined ? {} : { section_id: change.section_id }),
              ...(change.markdown === undefined
                ? {}
                : { document_content: { type: "markdown" as const, markdown: change.markdown } }),
            })),
          }),
        );
      }),
    });
  }),
);
