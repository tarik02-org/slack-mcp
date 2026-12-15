import { describe, expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Redacted from "effect/Redacted";

import { parseConfig } from "./load.ts";

const files: Readonly<Record<string, string>> = { "/run/secrets/xapp": "xapp-from-file\n" };

const environment = (env: Record<string, string>) =>
  Layer.mergeAll(
    ConfigProvider.layer(ConfigProvider.fromEnvRecord(env)),
    FileSystem.layerNoop({
      readFileString: (path) => {
        const contents = files[path];
        return contents === undefined
          ? Effect.fail(
              PlatformError.systemError({
                _tag: "NotFound",
                module: "FileSystem",
                method: "readFileString",
                pathOrDescriptor: path,
              }),
            )
          : Effect.succeed(contents);
      },
    }),
  );

const app = (events: string) => `
server:
  publicUrl: https://slack-mcp.example.com
  encryptionKey: !env? ENCRYPTION_KEY
apps:
  - id: A0CPGBNNY10
    name: Агєнтура Тараса
    clientId: "167637844023.12798396780034"
    clientSecret: !env APP_CLIENT_SECRET
    userScopes: [chat:write]
    events: ${events}
`;

describe("configuration secrets", () => {
  it.effect("resolves !env and !file into redacted values", () =>
    Effect.gen(function* () {
      const config = yield* parseConfig(app("{ _tag: SocketMode, appToken: !file /run/secrets/xapp }"), "config.yaml");
      const [first] = config.apps;
      expect(first === undefined ? undefined : Redacted.value(first.clientSecret)).toBe("client-secret");
      expect(first?.events._tag === "SocketMode" ? Redacted.value(first.events.appToken) : undefined).toBe(
        "xapp-from-file",
      );
    }).pipe(Effect.provide(environment({ APP_CLIENT_SECRET: "client-secret" }))),
  );

  it.effect("drops an optional !env? that is not set", () =>
    Effect.gen(function* () {
      const config = yield* parseConfig(app("{ _tag: None }"), "config.yaml");
      expect(config.server.encryptionKey).toBeUndefined();
    }).pipe(Effect.provide(environment({ APP_CLIENT_SECRET: "client-secret" }))),
  );

  it.effect("keeps an optional !env? that is set", () =>
    Effect.gen(function* () {
      const config = yield* parseConfig(app("{ _tag: None }"), "config.yaml");
      expect(config.server.encryptionKey === undefined ? undefined : Redacted.value(config.server.encryptionKey)).toBe(
        "key",
      );
    }).pipe(Effect.provide(environment({ APP_CLIENT_SECRET: "client-secret", ENCRYPTION_KEY: "key" }))),
  );

  it.effect("fails with the variable's name when a required !env is not set", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(parseConfig(app("{ _tag: None }"), "config.yaml"));
      expect(error._tag === "SecretUnavailable" ? [error.reason, error.source] : error._tag).toEqual([
        "EnvMissing",
        "APP_CLIENT_SECRET",
      ]);
    }).pipe(Effect.provide(environment({}))),
  );

  it.effect("fails with the path when a !file is unreadable", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        parseConfig(app("{ _tag: SocketMode, appToken: !file /run/secrets/missing }"), "config.yaml"),
      );
      expect(error._tag === "SecretUnavailable" ? [error.reason, error.source] : error._tag).toEqual([
        "FileUnreadable",
        "/run/secrets/missing",
      ]);
    }).pipe(Effect.provide(environment({ APP_CLIENT_SECRET: "client-secret" }))),
  );

  it.effect("reports an invalid file without quoting any secret", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        parseConfig(app("{ _tag: Webhook, appToken: !env APP_CLIENT_SECRET }"), "config.yaml"),
      );
      expect(error._tag).toBe("ConfigInvalid");
      expect(error.message).not.toContain("very-secret-value");
    }).pipe(Effect.provide(environment({ APP_CLIENT_SECRET: "very-secret-value" }))),
  );

  it.effect("applies defaults", () =>
    Effect.gen(function* () {
      const config = yield* parseConfig(app("{ _tag: None }"), "config.yaml");
      expect([config.passthrough.enabled, config.passthrough.attribution.footer, config.server.port]).toEqual([
        true,
        "*Sent using* {appName}",
        8080,
      ]);
    }).pipe(Effect.provide(environment({ APP_CLIENT_SECRET: "client-secret" }))),
  );
});
