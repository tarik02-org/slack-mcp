import { describe, expect, it } from "@effect/vitest";

import { directoryOf, rewriteMentions } from "./rewrite.ts";

const directory = directoryOf([
  { id: "U1", names: ["taras", "Taras K"] },
  { id: "U2", names: ["olena", "Olena"] },
  { id: "U3", names: ["alex"] },
  { id: "U4", names: ["alex.b", "Alex"] },
  // Names that collide with email domains and user ids, to prove those are never read as mentions.
  { id: "U9", names: ["example.com", "U2"] },
]);

describe("mention rewriting", () => {
  it("rewrites a unique handle or display name", () => {
    expect(rewriteMentions("hi @taras and @Olena!", directory)).toBe("hi <@U1> and <@U2>!");
    expect(rewriteMentions("cc @TarasK", directory)).toBe("cc <@U1>");
    expect(rewriteMentions("ping @alex.b.", directory)).toBe("ping <@U4>.");
  });

  it("leaves ambiguous and unknown names as written", () => {
    expect(rewriteMentions("@alex and @nobody", directory)).toBe("@alex and @nobody");
  });

  it("leaves emails, existing mentions, and code alone", () => {
    expect(rewriteMentions("mail taras@example.com", directory)).toBe("mail taras@example.com");
    expect(rewriteMentions("<@U2> said", directory)).toBe("<@U2> said");
    expect(rewriteMentions("run `@taras` then ```\n@olena\n``` @taras", directory)).toBe(
      "run `@taras` then ```\n@olena\n``` <@U1>",
    );
  });
});
