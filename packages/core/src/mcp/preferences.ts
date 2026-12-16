/** Reading client preferences from named settings, and which tools they offer. */
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { catalog, toolsets } from "./catalog.ts";
import type { Preferences } from "./ClientPreferences.ts";

export class PreferencesInvalid extends Schema.TaggedError<PreferencesInvalid, { readonly brand: unique symbol }>()(
  "PreferencesInvalid",
  { message: Schema.String },
) {}

const knownToolsets = Object.keys(toolsets);

const list = (value: string | undefined) =>
  value === undefined
    ? undefined
    : new Set(
        value
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item !== ""),
      );

/**
 * Preferences from named settings (`tools`, `toolsets`, `read_only`, `attribution`); `get` answers
 * a setting's raw value. Unknown tool or toolset names are refused, so a typo cannot hide everything.
 */
export const parsePreferences = (
  get: (name: string) => string | undefined,
): Result.Result<Preferences, PreferencesInvalid> => {
  const tools = list(get("tools"));
  const sets = list(get("toolsets"));
  const unknownTools = [...(tools ?? [])].filter((name) => !catalog.has(name));
  if (unknownTools.length > 0) {
    return Result.fail(new PreferencesInvalid({ message: `unknown tools: ${unknownTools.join(", ")}` }));
  }
  const unknownSets = [...(sets ?? [])].filter((name) => !knownToolsets.includes(name));
  if (unknownSets.length > 0) {
    return Result.fail(
      new PreferencesInvalid({
        message: `unknown toolsets: ${unknownSets.join(", ")} (known: ${knownToolsets.join(", ")})`,
      }),
    );
  }
  const readOnly = get("read_only");
  if (readOnly !== undefined && !["", "1", "true", "0", "false"].includes(readOnly)) {
    return Result.fail(new PreferencesInvalid({ message: "read_only is 1/true or 0/false" }));
  }
  const attribution = get("attribution")?.trim();
  return Result.succeed({
    tools,
    toolsets: sets,
    readOnly: readOnly === "" || readOnly === "1" || readOnly === "true",
    attribution: attribution === "" ? undefined : attribution,
  });
};

/** Whether the tool `name` is offered under `preferences`. */
export const offers = (preferences: Preferences, name: string) => {
  const entry = catalog.get(name);
  if (entry === undefined) {
    return true;
  }
  if (preferences.readOnly && !entry.readOnly) {
    return false;
  }
  if (preferences.tools === undefined && preferences.toolsets === undefined) {
    return true;
  }
  return preferences.tools?.has(name) === true || preferences.toolsets?.has(entry.toolset) === true;
};
