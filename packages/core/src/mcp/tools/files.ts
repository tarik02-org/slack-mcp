/** Files: upload (Slack's external upload flow) and read (metadata, and text content when small). */
import * as Files from "@distilled.cloud/slack/files";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { CurrentPrincipal } from "../../auth/principal.ts";
import { toJson } from "./common.ts";
import { failWithLog, invalid, ToolFailure } from "./failure.ts";
import { SlackCalls } from "./SlackCalls.ts";

const dependencies = [CurrentPrincipal];
/** Text read back into a tool result is capped; larger files return metadata only. */
const maxReadBytes = 512 * 1024;
const maxUploadBytes = 50 * 1024 * 1024;

export const UploadFile = Tool.make("upload_file", {
  description:
    "Upload a file and optionally share it to a channel or thread. Pass text as `content`, or binary as `content_base64`.",
  parameters: Schema.Struct({
    filename: Schema.String,
    content: Schema.optionalKey(Schema.String),
    content_base64: Schema.optionalKey(Schema.String),
    title: Schema.optionalKey(Schema.String),
    channel: Schema.optionalKey(Schema.String),
    thread_ts: Schema.optionalKey(Schema.String),
    initial_comment: Schema.optionalKey(Schema.String),
  }),
  success: Schema.Struct({ file_id: Schema.String }),
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, false);

export const ReadFile = Tool.make("read_file", {
  description: `A file's metadata, and its text content when it is text and at most ${maxReadBytes / 1024} KiB.`,
  parameters: Schema.Struct({ file: Schema.String.annotate({ description: "File id (F…)." }) }),
  success: Schema.Struct({ file: Schema.Json, content: Schema.NullOr(Schema.String) }),
  failure: ToolFailure,
  dependencies,
}).annotate(Tool.Readonly, true);

export const FileTools = Toolkit.make(UploadFile, ReadFile);

/** The fields of `files.info`'s file this tool reads; the rest is passed through. */
const FileFields = Schema.Struct({
  size: Schema.optionalKey(Schema.Finite),
  mimetype: Schema.optionalKey(Schema.String),
  url_private_download: Schema.optionalKey(Schema.String),
});
const decodeFileFields = Schema.decodeUnknownOption(FileFields);

const isText = (mimetype: string | undefined) =>
  mimetype !== undefined && (mimetype.startsWith("text/") || /json|xml|yaml|javascript|csv|markdown/.test(mimetype));

export const FileToolsLive = FileTools.toLayer(
  Effect.gen(function* () {
    const slack = yield* SlackCalls;
    const http = yield* HttpClient.HttpClient;
    const unreachable = new ToolFailure({ message: "Slack's file storage is unreachable", code: "unreachable" });

    return FileTools.of({
      upload_file: Effect.fn("Tools.upload_file")(function* (params) {
        const principal = yield* CurrentPrincipal;
        const bytes =
          params.content !== undefined
            ? Result.succeed(new TextEncoder().encode(params.content))
            : params.content_base64 !== undefined
              ? Base64.decode(params.content_base64)
              : undefined;
        if (bytes === undefined || Result.isFailure(bytes)) {
          return yield* invalid("pass `content` or valid `content_base64`");
        }
        if (bytes.success.length > maxUploadBytes) {
          return yield* invalid("files are limited to 50 MiB here");
        }
        const target = yield* slack.run(
          principal,
          Files.getUploadURLExternal({ filename: params.filename, length: bytes.success.length }),
        );
        // The upload URL is Slack's own (files.slack.com) and already authorizes the upload.
        const uploaded = yield* http
          .execute(HttpClientRequest.post(target.upload_url).pipe(HttpClientRequest.bodyUint8Array(bytes.success)))
          .pipe(
            // The upload URL is itself the credential, so the log gets the failure's kind, not the request.
            Effect.catchTag("HttpClientError", (error) =>
              Effect.logWarning("file upload failed").pipe(
                Effect.annotateLogs({ reason: error.reason._tag }),
                Effect.andThen(Effect.fail(unreachable)),
              ),
            ),
          );
        if (uploaded.status < 200 || uploaded.status >= 300) {
          return yield* Effect.logWarning("file upload refused").pipe(
            Effect.annotateLogs({ status: uploaded.status }),
            Effect.andThen(Effect.fail(unreachable)),
          );
        }
        yield* slack.run(
          principal,
          Files.completeUploadExternal({
            files: [{ id: target.file_id, title: params.title ?? params.filename }],
            ...(params.channel === undefined ? {} : { channel_id: params.channel }),
            ...(params.thread_ts === undefined ? {} : { thread_ts: params.thread_ts }),
            ...(params.initial_comment === undefined ? {} : { initial_comment: params.initial_comment }),
          }),
        );
        return { file_id: target.file_id };
      }),

      read_file: Effect.fn("Tools.read_file")(function* (params) {
        const principal = yield* CurrentPrincipal;
        const info = yield* slack.run(principal, Files.filesInfo({ file: params.file }));
        const file = yield* toJson(info.file);
        const fields = decodeFileFields(info.file);
        const readable = Option.filter(
          fields,
          (candidate) =>
            candidate.url_private_download !== undefined &&
            (candidate.size ?? Infinity) <= maxReadBytes &&
            isText(candidate.mimetype),
        );
        if (Option.isNone(readable) || readable.value.url_private_download === undefined) {
          return { file, content: null };
        }
        const token = yield* slack.userToken(principal);
        const downloaded = yield* http
          .execute(
            HttpClientRequest.get(readable.value.url_private_download).pipe(HttpClientRequest.bearerToken(token)),
          )
          .pipe(Effect.catchTag("HttpClientError", failWithLog(unreachable)));
        if (downloaded.status !== 200) {
          return yield* Effect.logWarning("file download refused").pipe(
            Effect.annotateLogs({ status: downloaded.status }),
            Effect.andThen(Effect.fail(unreachable)),
          );
        }
        const content = yield* downloaded.text.pipe(Effect.catchTag("HttpClientError", failWithLog(unreachable)));
        return { file, content: content.slice(0, maxReadBytes) };
      }),
    });
  }),
);
