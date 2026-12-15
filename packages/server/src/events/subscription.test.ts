import { describe, expect, it } from "@effect/vitest";

import type { SlackEvent } from "./event.ts";
import { matches } from "./subscription.ts";
import type { Target } from "./subscription.ts";

const viewer = { teamId: "T1", userId: "U_ME" };
const others = { includeOwn: false };
const thread: Target = { _tag: "Thread", channel: "C1", threadTs: "100.000" };

const message = (fields: Partial<Extract<SlackEvent, { type: "message" }>>): SlackEvent => ({
  type: "message",
  channel: "C1",
  ts: "200.000",
  user: "U_OTHER",
  ...fields,
});

describe("subscription matching", () => {
  it("matches a thread's replies and its parent, nothing else", () => {
    expect(matches(thread, others, viewer, message({ thread_ts: "100.000" }))).toBe(true);
    expect(matches(thread, others, viewer, message({ ts: "100.000" }))).toBe(true);
    expect(matches(thread, others, viewer, message({ thread_ts: "999.000" }))).toBe(false);
    expect(matches(thread, others, viewer, message({ channel: "C2", thread_ts: "100.000" }))).toBe(false);
  });

  it("matches edits and deletions of thread replies", () => {
    const edited = message({ subtype: "message_changed", message: { ts: "200.000", thread_ts: "100.000" } });
    const deleted = message({
      subtype: "message_deleted",
      deleted_ts: "200.000",
      previous_message: { ts: "200.000", thread_ts: "100.000" },
    });
    expect(matches(thread, others, viewer, edited)).toBe(true);
    expect(matches(thread, others, viewer, deleted)).toBe(true);
  });

  it("matches reactions to the thread's parent", () => {
    const reaction: SlackEvent = {
      type: "reaction_added",
      user: "U_OTHER",
      reaction: "eyes",
      item: { type: "message", channel: "C1", ts: "100.000" },
      event_ts: "300.000",
    };
    expect(matches(thread, others, viewer, reaction)).toBe(true);
  });

  it("skips the subscriber's own events unless asked", () => {
    const own = message({ user: "U_ME", thread_ts: "100.000" });
    expect(matches(thread, others, viewer, own)).toBe(false);
    expect(matches(thread, { includeOwn: true }, viewer, own)).toBe(true);
  });

  it("matches mentions of the subscriber only", () => {
    const mentions: Target = { _tag: "Mentions" };
    expect(matches(mentions, others, viewer, message({ text: "ping <@U_ME>" }))).toBe(true);
    expect(matches(mentions, others, viewer, message({ text: "ping <@U_SOMEONE>" }))).toBe(false);
  });

  it("matches direct messages by channel type", () => {
    const dms: Target = { _tag: "DirectMessages" };
    expect(matches(dms, others, viewer, message({ channel: "D1", channel_type: "im" }))).toBe(true);
    expect(matches(dms, others, viewer, message({ channel_type: "channel" }))).toBe(false);
  });

  it("matches joins in a channel", () => {
    const channel: Target = { _tag: "Channel", channel: "C1" };
    const join: SlackEvent = { type: "member_joined_channel", user: "U_NEW", channel: "C1" };
    expect(matches(channel, others, viewer, join)).toBe(true);
    expect(matches({ _tag: "Channel", channel: "C2" }, others, viewer, join)).toBe(false);
  });
});
