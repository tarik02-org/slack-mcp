/**
 * What a client asks of this connection: which tools it sees and the attribution footer text. Over
 * HTTP from query parameters or `X-Slack-MCP-*` headers, on stdio from the command line.
 */
import * as Context from "effect/Context";

export interface Preferences {
  /** Tool names to offer; with `toolsets`, the union. `undefined`: no restriction by name. */
  readonly tools: ReadonlySet<string> | undefined;
  readonly toolsets: ReadonlySet<string> | undefined;
  /** Hide every tool that writes to Slack or to this server. */
  readonly readOnly: boolean;
  /** Footer mrkdwn to use instead of the configured one, where the app allows it. */
  readonly attribution: string | undefined;
}

export class ClientPreferences extends Context.Service<ClientPreferences, Preferences>()(
  "@slack-mcp/server/ClientPreferences",
) {}
