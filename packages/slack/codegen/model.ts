/**
 * Turns the SDK's `Methods` class into a small type model: one payload and one response per
 * method, plus the named types they share. The TypeScript compiler runs on an in-memory host, so
 * it performs no I/O of its own.
 */
import * as Match from "effect/Match";
import Ts from "typescript-compiler";

export type Node =
  | { readonly kind: "string" }
  | { readonly kind: "number" }
  | { readonly kind: "boolean" }
  | { readonly kind: "null" }
  | { readonly kind: "json" }
  | { readonly kind: "literal"; readonly value: string | number | boolean }
  | { readonly kind: "array"; readonly items: Node }
  | { readonly kind: "object"; readonly fields: ReadonlyArray<Field>; readonly rest: Node | undefined }
  | { readonly kind: "union"; readonly members: ReadonlyArray<Node> }
  | { readonly kind: "ref"; readonly name: string };

export interface Field {
  readonly name: string;
  readonly node: Node;
  readonly optional: boolean;
  readonly description: string | undefined;
}

export interface Method {
  /** `chat.postMessage`. */
  readonly name: string;
  readonly description: string | undefined;
  readonly payload: Node;
  readonly response: Node;
}

export interface Model {
  /** Named types, each after the types it refers to. */
  readonly components: ReadonlyMap<string, Node>;
  readonly methods: ReadonlyArray<Method>;
  /** Every method the SDK declares, emitted or not. */
  readonly available: ReadonlyArray<string>;
}

export interface Options {
  readonly methods: ReadonlySet<string> | "all";
  readonly opaque: ReadonlySet<string>;
  readonly opaqueFields: ReadonlySet<string>;
}

export interface Sources {
  /** Virtual path (`/web/methods.d.ts`, `/types/index.d.ts`, `/lib/lib.es2022.d.ts`) to contents. */
  readonly files: ReadonlyMap<string, string>;
}

const json: Node = { kind: "json" };

const normalize = (name: string): string => {
  const parts: Array<string> = [];
  for (const part of name.split("/")) {
    if (part === "..") {
      parts.pop();
    } else if (part !== "." && part !== "") {
      parts.push(part);
    }
  }
  return `/${parts.join("/")}`;
};

/** The SDK name of a type worth a component of its own: not a generic instantiation, not a lib type. */
const nameOf = (type: Ts.Type): string | undefined => {
  if (type.aliasTypeArguments !== undefined) {
    return undefined;
  }
  const symbol = type.aliasSymbol ?? type.getSymbol();
  if (symbol === undefined || symbol.name.startsWith("__")) {
    return undefined;
  }
  const file = symbol.declarations?.[0]?.getSourceFile().fileName ?? "/lib";
  return file.startsWith("/lib") ? undefined : symbol.name;
};

const isReference = (type: Ts.Type): type is Ts.TypeReference =>
  (type.flags & Ts.TypeFlags.Object) !== 0 && "target" in type;

/** A structural key, to drop duplicate union members. */
const key: (node: Node) => string = Match.type<Node>().pipe(
  Match.discriminatorsExhaustive("kind")({
    literal: (node) => `literal:${typeof node.value}:${String(node.value)}`,
    array: (node) => `array<${key(node.items)}>`,
    object: (node) =>
      `{${node.fields.map((field) => `${field.name}${field.optional ? "?" : ""}:${key(field.node)}`).join(",")}${node.rest === undefined ? "" : `,...${key(node.rest)}`}}`,
    union: (node) => `(${node.members.map(key).join("|")})`,
    ref: (node) => `ref:${node.name}`,
    string: () => "string",
    number: () => "number",
    boolean: () => "boolean",
    null: () => "null",
    json: () => "json",
  }),
);

export const build = (sources: Sources, options: Options): Model => {
  const files = sources.files;
  const host: Ts.CompilerHost = {
    getSourceFile: (name, language) => {
      const source = files.get(name);
      return source === undefined ? undefined : Ts.createSourceFile(name, source, language, true);
    },
    getDefaultLibFileName: () => "/lib/lib.es2022.d.ts",
    getDefaultLibLocation: () => "/lib",
    writeFile: () => {},
    getCurrentDirectory: () => "/",
    getDirectories: () => [],
    fileExists: (name) => files.has(name),
    readFile: (name) => files.get(name),
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    resolveModuleNames: (names, containing) =>
      names.map((name) => {
        const base =
          name === "@slack/types"
            ? "/types/index"
            : name.startsWith(".")
              ? normalize(`${containing.slice(0, containing.lastIndexOf("/"))}/${name}`)
              : undefined;
        if (base === undefined) {
          // Runtime dependencies of the SDK (axios, eventemitter3, node:stream) stay unresolved: `any`.
          return undefined;
        }
        const file = [`${base}.d.ts`, `${base}/index.d.ts`].find((candidate) => files.has(candidate));
        return file === undefined ? undefined : { resolvedFileName: file, extension: Ts.Extension.Dts };
      }),
  };
  const program = Ts.createProgram(["/web/methods.d.ts"], { strict: true, skipLibCheck: true }, host);
  const checker = program.getTypeChecker();
  const declaration = program.getSourceFile("/web/methods.d.ts")?.statements.find(Ts.isClassDeclaration);
  if (declaration === undefined) {
    return { components: new Map(), methods: [], available: [] };
  }

  const components = new Map<string, Node>();
  const names = new Map<Ts.Type, string>();
  const inProgress = new Set<Ts.Type>();

  const resolve = (node: Node): Node => (node.kind === "ref" ? (components.get(node.name) ?? json) : node);

  /** Unions are kept loose: members that are objects merge into one, so decoding never picks a branch. */
  const unionOf = (input: ReadonlyArray<Node>): Node => {
    const flat = input.flatMap((node) => (node.kind === "union" ? node.members : [node]));
    if (flat.some((node) => node.kind === "json")) {
      return json;
    }
    const kinds = new Set(flat.map((node) => node.kind));
    const literals = flat.filter((node) => node.kind === "literal");
    const hasTrue = literals.some((node) => node.value === true);
    const hasFalse = literals.some((node) => node.value === false);
    const objects = flat.filter((node) => resolve(node).kind === "object");
    const rest: Array<Node> = flat.filter((node) => {
      if (resolve(node).kind === "object") {
        return false;
      }
      if (node.kind !== "literal") {
        return true;
      }
      if (typeof node.value === "boolean") {
        return !(hasTrue && hasFalse) && !kinds.has("boolean");
      }
      return !kinds.has(typeof node.value === "string" ? "string" : "number");
    });
    if (hasTrue && hasFalse) {
      rest.push({ kind: "boolean" });
    }
    if (objects.length === 1 && objects[0] !== undefined) {
      rest.push(objects[0]);
    } else if (objects.length > 1) {
      rest.push(merge(objects.map(resolve)));
    }
    const unique = [...new Map(rest.map((node) => [key(node), node])).values()];
    return unique.length === 1 && unique[0] !== undefined ? unique[0] : { kind: "union", members: unique };
  };

  const merge = (objects: ReadonlyArray<Node>): Node => {
    const order: Array<string> = [];
    const byName = new Map<string, { nodes: Array<Node>; required: number; description: string | undefined }>();
    const rests: Array<Node> = [];
    for (const object of objects) {
      if (object.kind !== "object") {
        continue;
      }
      if (object.rest !== undefined) {
        rests.push(object.rest);
      }
      for (const field of object.fields) {
        const entry = byName.get(field.name);
        if (entry === undefined) {
          order.push(field.name);
          byName.set(field.name, {
            nodes: [field.node],
            required: field.optional ? 0 : 1,
            description: field.description,
          });
        } else {
          entry.nodes.push(field.node);
          entry.required += field.optional ? 0 : 1;
        }
      }
    }
    const fields = order.flatMap((name) => {
      const entry = byName.get(name);
      return entry === undefined
        ? []
        : [
            {
              name,
              node: unionOf(entry.nodes),
              optional: entry.required < objects.length,
              description: entry.description,
            },
          ];
    });
    return { kind: "object", fields, rest: rests.length === 0 ? undefined : unionOf(rests) };
  };

  const describe = (symbol: Ts.Symbol): string | undefined => {
    const tag = symbol.getJsDocTags(checker).find((candidate) => candidate.name === "description");
    const text = Ts.displayPartsToString(tag?.text ?? symbol.getDocumentationComment(checker)).trim();
    return text === "" ? undefined : text;
  };

  const objectOf = (type: Ts.Type): Node => {
    const fields: Array<Field> = [];
    for (const property of checker.getPropertiesOfType(type)) {
      const at = property.valueDeclaration ?? property.declarations?.[0] ?? declaration;
      const propertyType = checker.getTypeOfSymbolAtLocation(property, at);
      // SDK unions forbid some fields with `?: never`; those fields have no wire representation.
      if ((propertyType.flags & (Ts.TypeFlags.Undefined | Ts.TypeFlags.Never)) !== 0) {
        continue;
      }
      fields.push({
        name: property.name,
        node: options.opaqueFields.has(property.name) ? json : convert(propertyType),
        optional: (property.flags & Ts.SymbolFlags.Optional) !== 0,
        description: describe(property),
      });
    }
    const index = checker.getIndexInfoOfType(type, Ts.IndexKind.String);
    return { kind: "object", fields, rest: index === undefined ? undefined : convert(index.type) };
  };

  const convert = (type: Ts.Type): Node => {
    const flags = type.flags;
    if ((flags & (Ts.TypeFlags.Any | Ts.TypeFlags.Unknown | Ts.TypeFlags.NonPrimitive)) !== 0) {
      return json;
    }
    if (type.isStringLiteral() || type.isNumberLiteral()) {
      return { kind: "literal", value: type.value };
    }
    if ((flags & Ts.TypeFlags.Boolean) !== 0) {
      return { kind: "boolean" };
    }
    if ((flags & Ts.TypeFlags.BooleanLiteral) !== 0) {
      return { kind: "literal", value: checker.typeToString(type) === "true" };
    }
    if ((flags & Ts.TypeFlags.String) !== 0) {
      return { kind: "string" };
    }
    if ((flags & Ts.TypeFlags.Number) !== 0) {
      return { kind: "number" };
    }
    if ((flags & Ts.TypeFlags.Null) !== 0) {
      return { kind: "null" };
    }
    const name = nameOf(type);
    if (name !== undefined && options.opaque.has(name)) {
      return json;
    }
    if (type.isUnion()) {
      const members = type.types.filter(
        (member) => (member.flags & (Ts.TypeFlags.Undefined | Ts.TypeFlags.Void | Ts.TypeFlags.Never)) === 0,
      );
      return named(type, name, () => unionOf(members.map(convert)));
    }
    if ((checker.isArrayType(type) || checker.isTupleType(type)) && isReference(type)) {
      const elements = checker.getTypeArguments(type);
      return { kind: "array", items: unionOf(elements.map(convert)) };
    }
    if ((flags & (Ts.TypeFlags.Object | Ts.TypeFlags.Intersection)) !== 0) {
      if (type.getCallSignatures().length > 0) {
        return json;
      }
      return named(type, name, () => objectOf(type));
    }
    return json;
  };

  /** A named SDK type becomes a component, once; a reference back into one being built is cut to JSON. */
  const named = (type: Ts.Type, name: string | undefined, make: () => Node): Node => {
    if (name === undefined) {
      return make();
    }
    const existing = names.get(type);
    if (existing !== undefined) {
      return { kind: "ref", name: existing };
    }
    if (inProgress.has(type)) {
      return json;
    }
    inProgress.add(type);
    const node = make();
    inProgress.delete(type);
    // An alias of another named type, or of something opaque, adds no component of its own.
    if (node.kind === "ref") {
      names.set(type, node.name);
      return node;
    }
    if (node.kind === "json") {
      return node;
    }
    // `Schema` is the generated module's own import; a type of that name gets a suffix.
    let unique = name === "Schema" ? "SchemaDefinition" : name;
    for (let suffix = 2; components.has(unique); suffix++) {
      unique = `${name}${suffix}`;
    }
    names.set(type, unique);
    components.set(unique, node);
    return { kind: "ref", name: unique };
  };

  const methods: Array<Method> = [];
  const available: Array<string> = [];
  const walk = (type: Ts.Type, path: ReadonlyArray<string>): void => {
    for (const property of type.getProperties()) {
      if (["constructor", "apiCall", "paginate", "filesUploadV2"].includes(property.name)) {
        continue;
      }
      const member = checker.getTypeOfSymbolAtLocation(property, property.valueDeclaration ?? declaration);
      const signature = member.getCallSignatures()[0];
      const name = [...path, property.name].join(".");
      if (signature === undefined) {
        walk(member, [...path, property.name]);
        continue;
      }
      const parameter = signature.parameters[0];
      const result = checker.getReturnTypeOfSignature(signature);
      const response = isReference(result) ? checker.getTypeArguments(result)[0] : undefined;
      // `files.uploadV2` is an SDK helper over several calls, not a Web API method.
      if (parameter === undefined || response === undefined || name === "files.uploadV2") {
        continue;
      }
      available.push(name);
      if (options.methods !== "all" && !options.methods.has(name)) {
        continue;
      }
      methods.push({
        name,
        description: describe(property),
        payload: convert(checker.getTypeOfSymbolAtLocation(parameter, property.valueDeclaration ?? declaration)),
        response: convert(response),
      });
    }
  };
  walk(checker.getTypeAtLocation(declaration), []);

  return { components, methods, available };
};
