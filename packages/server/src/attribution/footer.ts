/**
 * The attribution footer the server adds to every message it sends or edits. Clients cannot turn
 * it off: a client block carrying the footer's block id is replaced, not kept.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** The block id mcp.slack.com uses for its own footer. */
export const footerBlockId = "mcp_attribution_footer";

/** Slack's limits for a message. */
const maxBlocks = 50;
const maxSectionText = 3000;

export type Block = Schema.JsonObject;

/** The footer text to render, already resolved from the app's policy and the client's preference. */
export interface Attribution {
  readonly footer: string;
}

export interface OutgoingMessage {
  /** mrkdwn; with blocks, the notification fallback. */
  readonly text: string | undefined;
  readonly blocks: ReadonlyArray<Block> | undefined;
}

export interface AttributedMessage {
  readonly text: string | undefined;
  readonly blocks: ReadonlyArray<Block>;
}

export class MessageRejected extends Schema.TaggedError<MessageRejected, { readonly brand: unique symbol }>()(
  "MessageRejected",
  {
    message: Schema.String,
    reason: Schema.Literals(["Empty", "TooManyBlocks"]),
  },
) {}

export const footerBlock = (policy: Attribution, appName: string): Block => ({
  type: "context",
  block_id: footerBlockId,
  elements: [{ type: "mrkdwn", text: policy.footer.replaceAll("{appName}", appName) }],
});

/** Splits mrkdwn into section-sized parts, at line breaks where it can. */
const sections = (text: string): ReadonlyArray<Block> => {
  const parts: Array<string> = [];
  let rest = text;
  while (rest.length > maxSectionText) {
    const breakAt = rest.lastIndexOf("\n", maxSectionText);
    const cut = breakAt > 0 ? breakAt + 1 : maxSectionText;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  parts.push(rest);
  return parts.map((part) => ({ type: "section", text: { type: "mrkdwn", text: part } }));
};

/** `message` with the footer as its last block; text-only messages become sections first. */
export const attribute = Effect.fn("Attribution.attribute")(function* (
  message: OutgoingMessage,
  policy: Attribution,
  appName: string,
) {
  const own = message.blocks?.filter((block) => block["block_id"] !== footerBlockId);
  const content =
    own !== undefined && own.length > 0
      ? own
      : message.text !== undefined && message.text !== ""
        ? sections(message.text)
        : undefined;
  if (content === undefined) {
    return yield* new MessageRejected({ message: "a message needs text or blocks", reason: "Empty" });
  }
  if (content.length + 1 > maxBlocks) {
    return yield* new MessageRejected({
      message: `a message holds at most ${maxBlocks - 1} blocks besides the attribution footer, got ${content.length}`,
      reason: "TooManyBlocks",
    });
  }
  return { text: message.text, blocks: [...content, footerBlock(policy, appName)] } satisfies AttributedMessage;
});
