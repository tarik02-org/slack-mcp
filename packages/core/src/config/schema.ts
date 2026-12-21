/**
 * The configuration file's shape. It is built twice from one factory: with `SecretRef` secrets to
 * validate the file before any secret is read, and with `Redacted` secrets for the resolved value.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import { Secret, SecretRef } from "./secret.ts";

const withDefault =
  <S extends Schema.Top>(value: S["Encoded"]) =>
  (schema: S) =>
    schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

/** `A0CPGBNNY10`. */
export const AppId = Schema.String.check(Schema.isPattern(/^A[A-Z0-9]+$/));

export const defaultFooter = "*Sent using* {appName}";

/**
 * The attribution footer. `footer` is its mrkdwn (`{appName}` is replaced with the app's name),
 * `*Sent using* {appName}` when not set. `clientOverride` lets a client replace the text (never drop
 * the footer); it defaults to on when `footer` is not set, off when the operator chose a footer.
 */
export const AttributionPolicy = Schema.Struct({
  footer: Schema.optionalKey(Schema.String),
  clientOverride: Schema.optionalKey(Schema.Boolean),
}).pipe(
  Schema.decodeTo(
    Schema.Struct({ footer: Schema.String, clientOverride: Schema.optionalKey(Schema.Boolean) }),
    SchemaTransformation.transform({
      decode: (input): { readonly footer: string; readonly clientOverride?: boolean } => ({
        footer: input.footer ?? defaultFooter,
        clientOverride: input.clientOverride ?? input.footer === undefined,
      }),
      encode: (policy) => policy,
    }),
  ),
);
export type AttributionPolicy = typeof AttributionPolicy.Type;

/** Who may use this server, in every mode; an empty list does not restrict. */
export const Access = Schema.Struct({
  /** Workspace (team) ids. */
  teams: Schema.Array(Schema.String).pipe(withDefault([])),
  /** Slack user ids. */
  users: Schema.Array(Schema.String).pipe(withDefault([])),
});
export type Access = typeof Access.Type;

/** Request and resource limits, for every mode. */
export const Limits = Schema.Struct({
  /** MCP requests per second per Slack identity (team, user, app): a new token does not reset it. */
  requestsPerSecond: Schema.Int.check(Schema.isGreaterThan(0)).pipe(withDefault(5)),
  /**
   * Requests per second per client address, on every route but health, metrics and Slack's event
   * deliveries: covers sign-in and client registration, which carry no identity yet.
   */
  addressRequestsPerSecond: Schema.Int.check(Schema.isGreaterThan(0)).pipe(withDefault(20)),
  /** Active subscriptions per Slack identity. */
  maxSubscriptions: Schema.Int.check(Schema.isGreaterThan(0)).pipe(withDefault(20)),
  /** Webhooks per Slack identity. */
  maxWebhooks: Schema.Int.check(Schema.isGreaterThan(0)).pipe(withDefault(20)),
});

/** What this deployment offers; everything is on unless turned off. */
export const Features = Schema.Struct({
  /** Off: no subscription tools, resources or events, no event feeds; apps take `events: { _tag: None }`. */
  subscriptions: Schema.Boolean.pipe(withDefault(true)),
  /** Off: no webhook tools, no secret-claim route, no delivery worker. */
  webhooks: Schema.Boolean.pipe(withDefault(true)),
  /** Off: no Socket Mode, neither for configured apps nor with a client's `X-Slack-App-Token`. */
  socketMode: Schema.Boolean.pipe(withDefault(true)),
  /** Tool or toolset names never offered; clients narrow within what is left. */
  deniedTools: Schema.Array(Schema.String).pipe(withDefault([])),
});
export type Features = typeof Features.Type;

/** The features of a configuration; a file without `features` has them all. */
export const featuresOf = (config: { readonly features?: Features }): Features =>
  config.features ?? { subscriptions: true, webhooks: true, socketMode: true, deniedTools: [] };

export const EgressRule = Schema.Union([
  Schema.Struct({ cidr: Schema.String, allowHttp: Schema.Boolean.pipe(withDefault(false)) }),
  Schema.Struct({ host: Schema.String, allowHttp: Schema.Boolean.pipe(withDefault(false)) }),
]);
export type EgressRule = typeof EgressRule.Type;

const make = <S extends Schema.Top>(secret: S) => {
  const EventTransport = Schema.Union([
    Schema.TaggedStruct("SocketMode", { appToken: secret }),
    Schema.TaggedStruct("Http", { signingSecret: secret }),
    Schema.TaggedStruct("None", {}),
  ]);

  const SlackApp = Schema.Struct({
    id: AppId,
    name: Schema.String,
    clientId: Schema.String,
    clientSecret: secret,
    userScopes: Schema.Array(Schema.String),
    events: EventTransport,
    attribution: AttributionPolicy.pipe(withDefault({})),
  });

  const Server = Schema.Struct({
    /** The URL clients reach this server at; OAuth redirects and webhook links are built on it. */
    publicUrl: Schema.String,
    host: Schema.String.pipe(withDefault("0.0.0.0")),
    port: Schema.Int.pipe(withDefault(8080)),
    /** The Slack Web API base; point it at a local fake to try the server without Slack. */
    slackApiUrl: Schema.String.pipe(withDefault("https://slack.com/api/")),
    /** Slack's OAuth authorize page; point it at a local fake with `slackApiUrl`. */
    slackAuthorizeUrl: Schema.String.pipe(withDefault("https://slack.com/oauth/v2/authorize")),
    /**
     * Serve MCP request-scoped: no sessions and no server-held state between POSTs, `2026-07-28`
     * clients only; for serverless hosts and load balancers without stickiness.
     */
    stateless: Schema.optionalKey(Schema.Boolean),
    /**
     * The request header with the client's address when a proxy sits in front (`cf-connecting-ip`,
     * `x-forwarded-for`: its first entry); without it, the connection's peer.
     */
    clientAddressHeader: Schema.optionalKey(Schema.String),
    /** SQLite file of hosted mode. */
    database: Schema.String.pipe(withDefault("./data/slack-mcp.sqlite")),
    /** Signs Better Auth sessions and tokens (32+ random bytes). Hosted mode needs it. */
    authSecret: Schema.optionalKey(secret),
    /** AES-256-GCM key (base64, 32 bytes) for tokens and webhook secrets at rest. Required by hosted mode. */
    encryptionKey: Schema.optionalKey(secret),
  });

  const Passthrough = Schema.Struct({
    enabled: Schema.Boolean.pipe(withDefault(true)),
    /** App ids whose user tokens may connect; empty allows any app. */
    allowedApps: Schema.Array(AppId).pipe(withDefault([])),
    attribution: AttributionPolicy.pipe(withDefault({})),
  });

  const Webhooks = Schema.Struct({
    egress: Schema.Struct({ allow: Schema.Array(EgressRule).pipe(withDefault([])) }).pipe(withDefault({})),
    retry: Schema.Struct({
      maxAttempts: Schema.Int.pipe(withDefault(8)),
      initialDelaySeconds: Schema.Int.pipe(withDefault(10)),
      /** Consecutive failed deliveries after which a webhook is deactivated. */
      deactivateAfter: Schema.Int.pipe(withDefault(20)),
    }).pipe(withDefault({})),
  });

  const Subscriptions = Schema.Struct({
    /** `addressed_to_me` follows threads the user posted in during these days before subscribing (0: none). */
    backfillDays: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 90 })).pipe(withDefault(7)),
    /**
     * A subscription ends after this many days without a read of its resource: the default for signed-in
     * subscriptions, and the cap on `ttl_minutes` in every mode. Agents rarely unsubscribe, so forgotten
     * watches must idle out to free `limits.maxSubscriptions`.
     */
    idleDays: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 365 })).pipe(withDefault(7)),
  });

  const Observability = Schema.Struct({
    /** Minimum level written: Trace, Debug, Info (default), Warn, Error, None. */
    logLevel: Schema.optionalKey(Schema.Literals(["Trace", "Debug", "Info", "Warn", "Error", "None"])),
    /** `pretty` (default) for terminals, `json` or `logfmt` for log collectors. */
    logFormat: Schema.optionalKey(Schema.Literals(["pretty", "json", "logfmt"])),
    /** Exports traces, logs and metrics over OTLP/HTTP (JSON) to `endpoint` (e.g. `http://collector:4318`). */
    otlp: Schema.optionalKey(
      Schema.Struct({
        endpoint: Schema.String,
        /** Sent with every export, e.g. an `authorization` header for a hosted collector. */
        headers: Schema.optionalKey(Schema.Record(Schema.String, secret)),
        serviceName: Schema.optionalKey(Schema.String),
      }),
    ),
    /** Serves metrics in Prometheus text format at `path` (default `/metrics`), behind `token` when set. */
    prometheus: Schema.optionalKey(
      Schema.Struct({
        path: Schema.optionalKey(Schema.String.check(Schema.isStartingWith("/"))),
        token: Schema.optionalKey(secret),
      }),
    ),
  });

  return Schema.Struct({
    server: Server,
    limits: Limits.pipe(withDefault({})),
    features: Schema.optionalKey(Features),
    access: Schema.optionalKey(Access),
    apps: Schema.Array(SlackApp).pipe(withDefault([])),
    subscriptions: Subscriptions.pipe(withDefault({})),
    passthrough: Passthrough.pipe(withDefault({})),
    webhooks: Webhooks.pipe(withDefault({})),
    observability: Schema.optionalKey(Observability),
  });
};

/** The file as written: secrets are references. */
export const RawAppConfig = make(SecretRef);

/** The resolved configuration: secrets are `Redacted`. */
export const AppConfig = make(Secret);
export type AppConfig = typeof AppConfig.Type;
export type SlackApp = AppConfig["apps"][number];
export type EventTransport = SlackApp["events"];
