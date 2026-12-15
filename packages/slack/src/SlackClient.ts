import * as Context from "effect/Context";
import type * as HttpClient from "effect/http/HttpClient";

/** An `HttpClient` on the Web API's base url (`https://slack.com/api/`) that sends one credential. */
export class SlackClient extends Context.Service<SlackClient, HttpClient.HttpClient>()(
  "@slack-mcp/slack/SlackClient",
) {}
