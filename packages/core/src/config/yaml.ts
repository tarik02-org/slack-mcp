/** YAML with the secret tags, parsed into a tree whose tagged scalars are `SecretRef`s. */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { parse } from "yaml";
import type { ScalarTag } from "yaml";

import { ConfigSyntaxError } from "./error.ts";
import { SecretRef } from "./secret.ts";

export type Tree =
  | string
  | number
  | boolean
  | null
  | SecretRef
  | ReadonlyArray<Tree>
  | { readonly [key: string]: Tree };

export const Tree: Schema.Codec<Tree> = Schema.Union([
  Schema.String,
  Schema.Finite,
  Schema.Boolean,
  Schema.Null,
  SecretRef,
  Schema.Array(Schema.suspend((): Schema.Codec<Tree> => Tree)),
  Schema.Record(
    Schema.String,
    Schema.suspend((): Schema.Codec<Tree> => Tree),
  ),
]);
const decodeTree = Schema.decodeUnknownEffect(Tree);

const secretTags: ReadonlyArray<ScalarTag> = [
  { tag: "!env", resolve: (name) => ({ _tag: "Env", name: name.trim(), optional: false }) },
  { tag: "!env?", resolve: (name) => ({ _tag: "Env", name: name.trim(), optional: true }) },
  { tag: "!file", resolve: (path) => ({ _tag: "File", path: path.trim() }) },
];

/** Parses `text` read from `path`; `path` only names the file in errors. */
export const parseYaml = Effect.fn("Config.parseYaml")(function* (text: string, path: string) {
  const parsed = yield* Effect.try({
    try: () => parse(text, { customTags: [...secretTags], prettyErrors: true }),
    catch: () => new ConfigSyntaxError({ message: `${path}: not valid YAML`, path }),
  });
  return yield* decodeTree(parsed).pipe(
    Effect.catchTag("SchemaError", () =>
      Effect.fail(new ConfigSyntaxError({ message: `${path}: unsupported YAML value`, path })),
    ),
  );
});
