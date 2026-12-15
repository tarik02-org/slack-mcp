import * as McpServer from "effect/ai/McpServer";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Metric from "effect/Metric";

import { toolCalls, toolDuration } from "../observability/metrics.ts";

/**
 * Counts and times every tool call and logs it at debug. A tool's own `ToolFailure` reaches the
 * client as an `isError` result, so `ok` here means the call completed; `error` is an MCP error.
 */
export const ToolTelemetry = McpServer.middleware()((effect, { method, target }) =>
  method !== "tools/call"
    ? effect
    : Effect.flatMap(Clock.currentTimeMillis, (start) =>
        Effect.onExit(effect, (exit) =>
          Effect.flatMap(Clock.currentTimeMillis, (end) => {
            const outcome = Exit.isSuccess(exit) ? "ok" : "error";
            return Effect.all([
              Metric.update(Metric.withAttributes(toolCalls, { tool: target, outcome }), 1),
              Metric.update(Metric.withAttributes(toolDuration, { tool: target }), (end - start) / 1000),
              Effect.logDebug("tool call").pipe(
                Effect.annotateLogs({ tool: target, outcome, durationMs: end - start }),
              ),
            ]);
          }),
        ),
      ),
);
