/** The server's metrics; exported over OTLP and/or Prometheus when configured (section 12). */
import * as Metric from "effect/Metric";

const seconds = Metric.exponentialBoundaries({ start: 0.005, factor: 2, count: 14 });

export const toolCalls = Metric.counter("slack_mcp_tool_calls_total", {
  description: "MCP tool calls, by tool and outcome (ok, failed, error).",
});
export const toolDuration = Metric.histogram("slack_mcp_tool_call_duration_seconds", {
  description: "MCP tool call latency.",
  boundaries: seconds,
});

export const eventsReceived = Metric.counter("slack_mcp_events_received_total", {
  description: "Slack events received, by transport (socket_mode, http).",
});
export const eventsRouted = Metric.counter("slack_mcp_events_routed_total", {
  description: "Events matched to a subscription, by sink (inbox, webhook).",
});

export const subscriptionsActive = Metric.gauge("slack_mcp_subscriptions_active", {
  description: "Subscriptions not yet ended, as of the last sweep.",
});
export const subscriptionsEnded = Metric.counter("slack_mcp_subscriptions_ended_total", {
  description: "Subscriptions ended, by reason.",
});

export const webhookDeliveries = Metric.counter("slack_mcp_webhook_deliveries_total", {
  description: "Webhook delivery attempts, by outcome (delivered, retry, gone, blocked, failed).",
});
export const webhookDuration = Metric.histogram("slack_mcp_webhook_delivery_duration_seconds", {
  description: "Webhook delivery attempt latency.",
  boundaries: seconds,
});
export const webhooksDeactivated = Metric.counter("slack_mcp_webhooks_deactivated_total", {
  description: "Webhooks turned off after repeated failures or a 410.",
});

export const authFailures = Metric.counter("slack_mcp_auth_failures_total", {
  description: "Requests refused before reaching MCP, by reason.",
});
