/** Reads the YAML configuration, validates it, then resolves its secret references. */
import * as Cause from "effect/Cause";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { ConfigInvalid, SecretUnavailable } from "./error.ts";
import { AppConfig, featuresOf, RawAppConfig } from "./schema.ts";
import type { SecretRef } from "./secret.ts";
import { parseYaml } from "./yaml.ts";
import type { Tree } from "./yaml.ts";

const decodeRaw = Schema.decodeUnknownEffect(RawAppConfig);
const decodeResolved = Schema.decodeUnknownEffect(AppConfig);
const isSecretRef = (tree: Tree): tree is SecretRef =>
  typeof tree === "object" && tree !== null && "_tag" in tree && (tree._tag === "Env" || tree._tag === "File");

/** The secret's value, or `None` for a missing `!env?`. */
const resolveSecret = Effect.fn("Config.resolveSecret")(function* (ref: SecretRef) {
  if (ref._tag === "File") {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs.readFileString(ref.path).pipe(
      Effect.catchTag("PlatformError", (cause) =>
        Effect.fail(
          new SecretUnavailable({
            message: `secret file ${ref.path} is unreadable`,
            reason: "FileUnreadable",
            source: ref.path,
            cause,
          }),
        ),
      ),
    );
    // Secret files conventionally end with a newline that is not part of the secret.
    return Option.some(text.replace(/\r?\n$/, ""));
  }
  const value = yield* Config.option(Config.Redacted(ref.name)).pipe(
    // Only a missing variable is expected here; anything else is logged, then read as missing.
    Effect.catchTag("ConfigError", (error) =>
      Effect.logWarning(`environment variable ${ref.name} could not be read`, Cause.fail(error)).pipe(
        Effect.as(Option.none<Redacted.Redacted>()),
      ),
    ),
  );
  if (Option.isNone(value) && !ref.optional) {
    return yield* new SecretUnavailable({
      message: `environment variable ${ref.name} is not set`,
      reason: "EnvMissing",
      source: ref.name,
    });
  }
  return Option.map(value, Redacted.value);
});

/** Replaces every reference in `tree` with its value; a missing `!env?` removes its key. */
const resolveTree = (tree: Tree): Effect.Effect<Option.Option<Tree>, SecretUnavailable, FileSystem.FileSystem> => {
  if (isSecretRef(tree)) {
    return resolveSecret(tree);
  }
  if (Array.isArray(tree)) {
    return Effect.map(Effect.forEach(tree, resolveTree), (items) => Option.some(items.flatMap(Option.toArray)));
  }
  if (typeof tree === "object" && tree !== null) {
    return Effect.map(
      Effect.forEach(Object.entries(tree), ([key, value]) =>
        Effect.map(
          resolveTree(value),
          Option.map((resolved): readonly [string, Tree] => [key, resolved]),
        ),
      ),
      (entries) => Option.some(Object.fromEntries(entries.flatMap(Option.toArray))),
    );
  }
  return Effect.succeedSome(tree);
};

/** Settings that need a feature this configuration turned off. */
export const featureConflicts = (config: AppConfig): ReadonlyArray<string> => {
  const features = featuresOf(config);
  return config.apps.flatMap((app) =>
    app.events._tag === "None"
      ? []
      : !features.subscriptions
        ? [`apps[${app.id}].events needs features.subscriptions`]
        : app.events._tag === "SocketMode" && !features.socketMode
          ? [`apps[${app.id}].events is Socket Mode, but features.socketMode is off`]
          : [],
  );
};

/** The configuration in `text`, read from `path` (which only names the file in errors). */
export const parseConfig = Effect.fn("Config.parse")(function* (text: string, path: string) {
  const tree = yield* parseYaml(text, path);
  // Validate while secrets are still references, so a schema error can never quote a secret.
  yield* decodeRaw(tree).pipe(
    Effect.catchTag("SchemaError", (error) =>
      Effect.fail(new ConfigInvalid({ message: `${path}: ${error.message}`, path, cause: error })),
    ),
  );
  const resolved = yield* resolveTree(tree);
  const config = yield* decodeResolved(Option.getOrNull(resolved)).pipe(
    // No cause: secrets are resolved now, and a schema issue would quote them.
    Effect.catchTag("SchemaError", () =>
      Effect.fail(new ConfigInvalid({ message: `${path}: a required secret resolved to nothing`, path })),
    ),
  );
  const conflicts = featureConflicts(config);
  if (conflicts.length > 0) {
    return yield* new ConfigInvalid({ message: `${path}: ${conflicts.join("; ")}`, path });
  }
  return config;
});

export const loadConfig = Effect.fn("Config.load")(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs
    .readFileString(path)
    .pipe(
      Effect.catchTag("PlatformError", (cause) =>
        Effect.fail(new ConfigInvalid({ message: `${path}: cannot read the configuration file`, path, cause })),
      ),
    );
  return yield* parseConfig(text, path);
});
