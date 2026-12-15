import type * as Schema from "effect/Schema";
import type * as SchemaIssue from "effect/SchemaIssue";

const pathText = (path: ReadonlyArray<PropertyKey>) => (path.length === 0 ? "(root)" : path.map(String).join("."));

/**
 * Where a decode failed and the kind of mismatch, never the values: safe to log for payloads that
 * carry secrets (token answers), where the error itself must not be logged.
 */
export const issueOutline = (error: Schema.SchemaError, limit = 10): ReadonlyArray<string> => {
  const lines: Array<string> = [];
  const walk = (issue: SchemaIssue.Issue, path: ReadonlyArray<PropertyKey>) => {
    if (lines.length >= limit) {
      return;
    }
    switch (issue._tag) {
      case "Pointer":
        walk(issue.issue, [...path, ...issue.path]);
        break;
      case "Filter":
      case "Encoding":
        walk(issue.issue, path);
        break;
      case "Composite":
      case "AnyOf":
        for (const inner of issue.issues) {
          walk(inner, path);
        }
        break;
      case "InvalidType":
        lines.push(`${pathText(path)}: expected ${issue.ast._tag}`);
        break;
      case "InvalidValue":
      case "MissingKey":
      case "UnexpectedKey":
      case "Forbidden":
      case "OneOf":
        lines.push(`${pathText(path)}: ${issue._tag}`);
        break;
    }
  };
  walk(error.issue, []);
  return lines;
};
