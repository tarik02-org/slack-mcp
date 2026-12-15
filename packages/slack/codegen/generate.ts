/**
 * Generates `src/web/**` from the installed `@slack/web-api` declarations.
 * `node codegen/generate.ts` writes; `--check` fails when the checked-in files differ.
 */
import { pascalCase } from "change-case";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as Emit from "./emit.ts";
import * as Model from "./model.ts";
import * as Overrides from "./overrides.ts";

class CodegenError extends Schema.TaggedError<CodegenError, { readonly brand: unique symbol }>()("CodegenError", {
  message: Schema.String,
  problems: Schema.Array(Schema.String),
}) {}

class CompilerFailed extends Schema.TaggedError<CompilerFailed, { readonly brand: unique symbol }>()("CompilerFailed", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

const PackageJson = Schema.fromJsonString(Schema.Struct({ name: Schema.String, version: Schema.String }));
const decodePackageJson = Schema.decodeUnknownEffect(PackageJson);

/** Reads every `.d.ts` under `directory` into `files`, keyed under `prefix`. */
const readDeclarations = Effect.fn("SlackCodegen.readDeclarations")(function* (
  directory: string,
  prefix: string,
  files: Map<string, string>,
  filter: (name: string) => boolean = (name) => name.endsWith(".d.ts"),
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  for (const name of yield* fs.readDirectory(directory, { recursive: true })) {
    if (filter(name)) {
      files.set(`${prefix}/${name.split(path.sep).join("/")}`, yield* fs.readFileString(path.join(directory, name)));
    }
  }
});

const generate = Effect.fn("SlackCodegen.generate")(function* (check: boolean) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* path.fromFileUrl(new URL("../", import.meta.url));

  const webApiDist = path.dirname(yield* path.fromFileUrl(new URL(import.meta.resolve("@slack/web-api"))));
  const webApi = yield* fs.realPath(path.dirname(webApiDist));
  // pnpm installs a package's dependencies beside it, so the SDK's own @slack/types is the one it declares against.
  const types = path.join(webApi, "..", "types");
  const compiler = path.dirname(yield* path.fromFileUrl(new URL(import.meta.resolve("typescript-compiler"))));
  const sdk = yield* decodePackageJson(yield* fs.readFileString(path.join(webApi, "package.json")));
  const source = `${sdk.name}@${sdk.version}`;

  const files = new Map<string, string>();
  yield* readDeclarations(path.join(webApi, "dist"), "/web", files);
  yield* readDeclarations(path.join(types, "dist"), "/types", files);
  yield* readDeclarations(compiler, "/lib", files, (name) => /^lib\.[a-z0-9.]+\.d\.ts$/.test(name));

  const model = yield* Effect.try({
    try: () =>
      Model.build(
        { files, path },
        {
          methods: Overrides.methods === "all" ? "all" : new Set(Overrides.methods),
          opaque: Overrides.opaque,
          opaqueFields: Overrides.opaqueFields,
        },
      ),
    catch: (cause) => new CompilerFailed({ message: "compiling the SDK declarations failed", cause }),
  });

  const problems: Array<string> = [];
  if (Overrides.methods !== "all") {
    for (const method of Overrides.methods) {
      if (!model.available.includes(method)) {
        problems.push(`${method}: the SDK declares no such method`);
      }
    }
  }

  const components = new Map(model.components);
  /** The component a method's root refers to, created when the root is anonymous. */
  const rootOf = (node: Model.Node, fallback: string) => {
    if (node.kind === "ref") {
      return node.name;
    }
    components.set(fallback, node);
    return fallback;
  };

  const families = new Map<string, Array<Emit.Operation>>();
  for (const method of model.methods) {
    const base = pascalCase(method.name);
    const payload = rootOf(method.payload, `${base}Payload`);
    const response = rootOf(method.response, `${base}Response`);

    // `OptionalArgument<object>`: the method takes no arguments.
    const payloadNode =
      method.payload.kind === "json"
        ? { kind: "object" as const, fields: [], rest: undefined }
        : components.get(payload);
    if (payloadNode?.kind !== "object") {
      problems.push(`${method.name}: the payload is not an object`);
      continue;
    }
    const payloadFields = payloadNode.fields.filter((field) => !Overrides.droppedPayloadFields.has(field.name));
    components.set(payload, { ...payloadNode, fields: payloadFields });

    const responseNode = components.get(response);
    const required = new Set(Overrides.required[method.name] ?? []);
    if (responseNode?.kind !== "object") {
      problems.push(`${method.name}: the response is not an object`);
      continue;
    }
    for (const name of required) {
      if (!responseNode.fields.some((field) => field.name === name)) {
        problems.push(`${method.name}: required response field ${name} is not declared`);
      }
    }
    components.set(response, {
      ...responseNode,
      fields: responseNode.fields.map((field) =>
        required.has(field.name)
          ? { name: field.name, node: field.node, optional: false, description: field.description }
          : field,
      ),
    });

    const family = Emit.familyOf(method.name);
    const operations = families.get(family) ?? [];
    operations.push({ method, payload, response, payloadOptional: payloadFields.every((field) => field.optional) });
    families.set(family, operations);
  }
  if (problems.length > 0) {
    return yield* new CodegenError({ message: `${problems.length} problem(s): ${problems.join("; ")}`, problems });
  }

  const names = [...families.keys()].toSorted();
  const outputs = new Map<string, string>([
    ["schemas.ts", Emit.schemas(source, components)],
    ["index.ts", Emit.index(source, names)],
    ...names.map((name): [string, string] => [`${name}.ts`, Emit.family(source, name, families.get(name) ?? [])]),
  ]);

  const directory = path.join(root, "src", "web");
  yield* fs.makeDirectory(directory, { recursive: true });
  const stale = (yield* fs.readDirectory(directory)).filter((name) => !outputs.has(name));
  const drift: Array<string> = [];
  for (const [name, contents] of outputs) {
    const target = path.join(directory, name);
    const current = (yield* fs.exists(target)) ? yield* fs.readFileString(target) : undefined;
    if (current === contents) {
      continue;
    }
    drift.push(name);
    if (!check) {
      yield* fs.writeFileString(target, contents);
    }
  }
  for (const name of stale) {
    drift.push(`${name} (stale)`);
    if (!check) {
      yield* fs.remove(path.join(directory, name));
    }
  }
  if (check && drift.length > 0) {
    return yield* new CodegenError({
      message: `src/web is out of date (${drift.join(", ")}); run \`pnpm generate\``,
      problems: drift,
    });
  }
  yield* Effect.logInfo(
    `${source}: ${model.methods.length} of ${model.available.length} methods, ${components.size} schemas, ${drift.length} file(s) ${check ? "checked" : "written"}`,
  );
  return drift;
});

const command = Command.make("generate", { check: Flag.Boolean("check").pipe(Flag.withDefault(false)) }, ({ check }) =>
  generate(check),
);

Command.run(command, { version: "0.0.0" }).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
