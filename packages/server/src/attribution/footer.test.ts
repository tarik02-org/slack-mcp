import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { attribute } from "./footer.ts";

const policy = { footer: "*Sent using* {appName}" };
const footer = {
  type: "context",
  block_id: "mcp_attribution_footer",
  elements: [{ type: "mrkdwn", text: "*Sent using* Агєнтура Тараса" }],
};
const dividers = (count: number) => Array.from({ length: count }, () => ({ type: "divider" }));
const decodeSection = Schema.decodeUnknownSync(Schema.Struct({ text: Schema.Struct({ text: Schema.String }) }));
const section = (text: string) => ({ type: "section", text: { type: "mrkdwn", text } });

describe("attribution footer", () => {
  it.effect("turns text into a section and appends the footer, keeping the text as fallback", () =>
    Effect.gen(function* () {
      const message = yield* attribute({ text: "hello *world*", blocks: undefined }, policy, "Агєнтура Тараса");
      expect(message).toEqual({ text: "hello *world*", blocks: [section("hello *world*"), footer] });
    }),
  );

  it.effect("appends the footer after the client's blocks", () =>
    Effect.gen(function* () {
      const blocks = [{ type: "divider" }, section("a")];
      const message = yield* attribute({ text: "fallback", blocks }, policy, "Агєнтура Тараса");
      expect(message.blocks).toEqual([...blocks, footer]);
    }),
  );

  it.effect("replaces a client block that claims the footer's id", () =>
    Effect.gen(function* () {
      const spoof = { type: "context", block_id: "mcp_attribution_footer", elements: [] };
      const message = yield* attribute({ text: undefined, blocks: [section("a"), spoof] }, policy, "Агєнтура Тараса");
      expect(message.blocks).toEqual([section("a"), footer]);
    }),
  );

  it.effect("accepts 49 client blocks and rejects 50", () =>
    Effect.gen(function* () {
      const fits = yield* attribute({ text: undefined, blocks: dividers(49) }, policy, "x");
      expect(fits.blocks).toHaveLength(50);
      const error = yield* Effect.flip(attribute({ text: undefined, blocks: dividers(50) }, policy, "x"));
      expect(error.reason).toBe("TooManyBlocks");
    }),
  );

  it.effect("splits long text into sections of at most 3000 characters at line breaks", () =>
    Effect.gen(function* () {
      const line = `${"x".repeat(96)}\n`;
      const text = line.repeat(70);
      const message = yield* attribute({ text, blocks: undefined }, policy, "x");
      const texts = message.blocks.slice(0, -1).map((block) => decodeSection(block).text.text);
      expect(texts.every((part) => part.length <= 3000)).toBe(true);
      expect(texts.every((part) => part.endsWith("\n"))).toBe(true);
      expect(texts.join("")).toBe(text);
    }),
  );

  it.effect("rejects a message with neither text nor blocks", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(attribute({ text: "", blocks: [] }, policy, "x"));
      expect(error.reason).toBe("Empty");
    }),
  );
});
