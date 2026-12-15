import type { D1Database } from "@cloudflare/workers-types";

/** The Worker's bindings: the D1 database, the YAML configuration, and the secrets it names with `!env`. */
export interface Env {
  readonly DB: D1Database;
  /** The configuration file's YAML, as a variable (`wrangler.jsonc` `vars`); secrets stay in Worker secrets. */
  readonly SLACK_MCP_CONFIG: string;
  readonly [binding: string]: unknown;
}

/** The string bindings (variables and secrets), for `!env` references. */
export const stringBindings = (env: Env) =>
  Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
