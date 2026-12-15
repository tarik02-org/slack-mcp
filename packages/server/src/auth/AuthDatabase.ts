import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";
import type { BetterAuthOptions } from "better-auth";
import * as Context from "effect/Context";

/** What hosted sign-in needs from the runtime: Better Auth's database and a guarded metadata fetch. */
export class AuthDatabase extends Context.Service<
  AuthDatabase,
  {
    readonly database: BetterAuthOptions["database"];
    readonly fetchClientMetadataResource: ClientMetadataResourceFetch;
  }
>()("@slack-mcp/server/AuthDatabase") {}
