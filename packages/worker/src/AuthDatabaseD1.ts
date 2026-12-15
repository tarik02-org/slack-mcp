/**
 * Better Auth on the D1 binding. CIMD metadata documents are fetched with `fetch` after the URL
 * check (`decideUrl`), never following redirects: Workers cannot pin an address.
 */
import type { D1Database } from "@cloudflare/workers-types";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";
import { AuthDatabase } from "@slack-mcp/core/auth/AuthDatabase";
import { decideUrl } from "@slack-mcp/core/webhook/egress";
import * as Layer from "effect/Layer";

const fetchClientMetadataResource: ClientMetadataResourceFetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  const decision = decideUrl(url, []);
  if (decision._tag === "Denied") {
    return Promise.reject(new Error(`client metadata URL refused (${decision.reason})`));
  }
  return fetch(input, { ...init, redirect: "manual" });
};

export const AuthDatabaseD1 = (db: D1Database) =>
  Layer.succeed(AuthDatabase, AuthDatabase.of({ database: db, fetchClientMetadataResource }));
