/**
 * Socket Mode over `effect/socket`: `apps.connections.open` for a wss url, one WebSocket per
 * connection, every envelope acknowledged before it is delivered, a new connection on `disconnect`.
 */
import * as Apps from "@distilled.cloud/slack/apps";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";

const envelope = {
  envelope_id: Schema.String,
  payload: Schema.Json,
  accepts_response_payload: Schema.optionalKey(Schema.Boolean),
  retry_attempt: Schema.optionalKey(Schema.Finite),
  retry_reason: Schema.optionalKey(Schema.String),
};

/** A delivery Slack expects acknowledged within three seconds. */
export const Envelope = Schema.Union([
  Schema.Struct({ type: Schema.Literal("events_api"), ...envelope }),
  Schema.Struct({ type: Schema.Literal("interactive"), ...envelope }),
  Schema.Struct({ type: Schema.Literal("slash_commands"), ...envelope }),
]);
export type Envelope = typeof Envelope.Type;

const Frame = Schema.Union([
  Envelope,
  Schema.Struct({ type: Schema.Literal("hello") }),
  Schema.Struct({ type: Schema.Literal("disconnect"), reason: Schema.optionalKey(Schema.String) }),
]);
type Frame = typeof Frame.Type;

const decodeFrame = Schema.decodeUnknownEffect(Schema.fromJsonString(Frame));
const AckJson = Schema.fromJsonString(Schema.Struct({ envelope_id: Schema.String }));
const encodeAck = Schema.encodeEffect(AckJson);

const isEnvelope = (frame: Frame): frame is Envelope => frame.type !== "hello" && frame.type !== "disconnect";

/** The envelopes of one connection to `url`; the stream ends when Slack asks to reconnect or closes. */
export const connection = (url: string) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const socket = yield* Socket.makeWebSocket(url, { openTimeout: Duration.seconds(15) });
      const writer = yield* socket.writer;
      const pull = yield* Socket.readerString(socket);

      const handle = Effect.fn("SocketMode.handle")(function* (text: string) {
        const frame = yield* decodeFrame(text);
        if (isEnvelope(frame)) {
          yield* writer.write(yield* encodeAck({ envelope_id: frame.envelope_id }));
          yield* Effect.logTrace("Socket Mode envelope acknowledged").pipe(
            Effect.annotateLogs({ type: frame.type, envelopeId: frame.envelope_id, retry: frame.retry_attempt ?? 0 }),
          );
        } else if (frame.type === "hello") {
          yield* Effect.logInfo("Socket Mode connected");
        } else {
          yield* Effect.logDebug("Slack asked Socket Mode to reconnect").pipe(
            Effect.annotateLogs({ reason: frame.reason ?? "unspecified" }),
          );
        }
        return frame;
      });

      return Stream.fromPull(Effect.succeed(pull)).pipe(
        Stream.mapEffect((text) =>
          handle(text).pipe(
            Effect.catchTag("SchemaError", (error) =>
              Effect.as(Effect.logWarning("Socket Mode: unreadable frame", Cause.fail(error)), {
                type: "hello" as const,
              }),
            ),
          ),
        ),
        Stream.takeWhile((frame) => frame.type !== "disconnect"),
        Stream.filter(isEnvelope),
        Stream.catchTag("SocketError", (error) =>
          error.reason._tag === "SocketCloseError" ? Stream.empty : Stream.fail(error),
        ),
      );
    }),
  );

const refused = (error: { readonly _tag: string }) => error._tag === "Unauthorized" || error._tag === "Forbidden";

/**
 * Envelopes for the app whose app-level token `@distilled.cloud/slack/Credentials` provides, across
 * reconnects. Fails only when Slack refuses the token; transport failures reconnect with backoff.
 */
export const envelopes = Stream.unwrap(Effect.map(Apps.connectionsOpen({}), (opened) => connection(opened.url))).pipe(
  Stream.repeat(Schedule.forever),
  // A refused token ends the stream and is the caller's to report; everything else is logged here and retried.
  Stream.tapError((error) =>
    refused(error) ? Effect.void : Effect.logWarning("Socket Mode connection failed; reconnecting", Cause.fail(error)),
  ),
  Stream.retry(($) =>
    $(Schedule.min([Schedule.exponential(Duration.seconds(1)), Schedule.spaced(Duration.seconds(30))])).pipe(
      Schedule.while(({ input }) => !refused(input)),
    ),
  ),
);
