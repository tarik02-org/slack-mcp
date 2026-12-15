/**
 * Platform seam: Better Auth on Kysely's `NodeSqliteDialect`, which takes a `node:sqlite`
 * `DatabaseSync` the caller opens. It shares the SQLite file with the Effect client (WAL).
 *
 * Slack OAuth is the only sign-in: the `slack-sign-in` endpoint (server-only) creates or links the
 * Better Auth user of a Slack identity and starts its session. Given the signed `oauth_query` of
 * an MCP authorization, the OAuth provider resumes that authorization right after sign-in.
 */
import { DatabaseSync } from "node:sqlite";

import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { NodeSqliteDialect } from "@better-auth/kysely-adapter/node-sqlite-dialect";
import { mcp, requireMcpAuth } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import type { BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { getMigrations } from "better-auth/db/migration";
import { jwt } from "better-auth/plugins";
import * as Schema from "effect/Schema";
import { Kysely } from "kysely";

export const SignInBody = Schema.Struct({
  /** `slack:<app id>`. */
  providerId: Schema.String,
  /** `<team id>:<user id>`. */
  accountId: Schema.String,
  email: Schema.String,
  /** A Slack-reported address (links to an existing user with that email); synthetic ones do not. */
  emailVerified: Schema.Boolean,
  name: Schema.String,
  image: Schema.optionalKey(Schema.String),
  oauth_query: Schema.optionalKey(Schema.String),
});

const slackSignIn = () =>
  ({
    id: "slack-sign-in",
    endpoints: {
      slackSignIn: createAuthEndpoint(
        "/slack/sign-in",
        { method: "POST", body: Schema.toStandardSchemaV1(SignInBody), metadata: { SERVER_ONLY: true } },
        async (ctx) => {
          const { providerId, accountId, email, emailVerified, name, image } = ctx.body;
          const adapter = ctx.context.internalAdapter;
          const owner = await adapter.findAccountOwnerByKey({ providerId, accountId });
          if (owner?.kind === "orphaned") {
            await adapter.deleteAccount(owner.account.id);
          }
          let user = owner?.kind === "owned" ? owner.user : null;
          if (user === null) {
            const byEmail = emailVerified ? await adapter.findUserByEmail(email) : null;
            if (byEmail === null) {
              user = (
                await adapter.createOAuthUser(
                  { email, name, emailVerified, ...(image === undefined ? {} : { image }) },
                  { providerId, accountId },
                )
              ).user;
            } else {
              user = byEmail.user;
              await adapter.linkAccount({ userId: user.id, providerId, accountId });
            }
          }
          const session = await adapter.createSession(user.id);
          await setSessionCookie(ctx, { session, user });
          return ctx.json({ userId: user.id });
        },
      ),
    },
  }) satisfies BetterAuthPlugin;

export interface BetterAuthOptions {
  readonly filename: string;
  readonly publicUrl: string;
  readonly secret: string;
}

export const mcpResource = (publicUrl: string) => new URL("/mcp", publicUrl).href;

export const makeBetterAuth = (options: BetterAuthOptions) => {
  const database = new DatabaseSync(options.filename, { timeout: 5_000 });
  const instance = betterAuth({
    appName: "slack-mcp",
    baseURL: options.publicUrl,
    secret: options.secret,
    database: { db: new Kysely({ dialect: new NodeSqliteDialect({ database }) }), type: "sqlite", transaction: true },
    emailAndPassword: { enabled: false },
    plugins: [
      jwt(),
      mcp({
        loginPage: "/login",
        consentPage: "/consent",
        resource: mcpResource(options.publicUrl),
        scopes: ["openid", "profile", "email", "offline_access", "mcp"],
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
      }),
      cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
      slackSignIn(),
    ],
  });
  return {
    instance,
    migrate: async () => {
      const { runMigrations } = await getMigrations(instance.options);
      await runMigrations();
    },
    /** Verifies an MCP access token; `null` passes Better Auth's rejection (with its challenge) through. */
    verify: (request: Request) =>
      new Promise<{ readonly userId: string } | { readonly rejection: Response }>((resolve, reject) => {
        const handler = requireMcpAuth(
          instance,
          (_request, claims) => {
            if (typeof claims.sub === "string") {
              resolve({ userId: claims.sub });
            }
            return new Response(null, { status: 204 });
          },
          { resource: mcpResource(options.publicUrl), requiredScopes: ["mcp"] },
        );
        handler(request).then((response) => resolve({ rejection: response }), reject);
      }),
    close: () => database.close(),
  };
};

export type BetterAuth = ReturnType<typeof makeBetterAuth>;
