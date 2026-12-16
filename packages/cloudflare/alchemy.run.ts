/**
 * The Cloudflare deployment: the D1 database and the Worker. `SLACK_MCP_CONFIG` (the YAML) and every
 * variable it reads with `!env` come from the deploying environment and are bound as Worker secrets.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Stack } from "alchemy/Stack";
import { localState } from "alchemy/State";
import * as Effect from "effect/Effect";

import Worker from "./src/worker.ts";

export default Stack(
  "slack-mcp",
  { providers: Cloudflare.providers(), state: localState() },
  Effect.gen(function* () {
    const worker = yield* Worker;
    return { url: worker.url };
  }),
);
