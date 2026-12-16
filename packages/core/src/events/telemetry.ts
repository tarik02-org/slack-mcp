import * as Effect from "effect/Effect";
import * as Metric from "effect/Metric";

import { eventsReceived } from "../observability/metrics.ts";
import type { EventCallback } from "./event.ts";

/** Counts and trace-logs each event a transport yields. */
export const received = (transport: "socket_mode" | "http") => (event: EventCallback) =>
  Effect.all([
    Metric.update(Metric.withAttributes(eventsReceived, { transport }), 1),
    Effect.logTrace("Slack event received").pipe(
      Effect.annotateLogs({ transport, eventId: event.event_id, type: event.event.type, teamId: event.team_id }),
    ),
  ]);
