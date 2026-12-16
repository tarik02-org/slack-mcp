import { describe, expect, it } from "@effect/vitest";

import { compactMatch } from "./search.ts";

describe("search matches", () => {
  it("names the thread of a reply from its permalink", () => {
    const reply = compactMatch({
      text: "could you merge the fixes?",
      user: "U03HUKCHK9P",
      username: "andrii",
      channel: { id: "C032P7DPY4R", name: "development" },
      ts: "1796886975.877209",
      permalink: "https://brokenbuild.slack.com/archives/C032P7DPY4R/p1796886975877209?thread_ts=1796736008.858159",
      blocks: [{ type: "rich_text" }],
      files: [{ id: "F0CMCRV6M4G", name: "image.png" }],
    });
    expect(reply).toEqual({
      text: "could you merge the fixes?",
      user: "U03HUKCHK9P",
      username: "andrii",
      channel: { id: "C032P7DPY4R", name: "development" },
      ts: "1796886975.877209",
      thread_ts: "1796736008.858159",
      permalink: "https://brokenbuild.slack.com/archives/C032P7DPY4R/p1796886975877209?thread_ts=1796736008.858159",
      files: ["F0CMCRV6M4G"],
    });
  });

  it("leaves thread_ts out for a thread's parent and a plain message", () => {
    const base = { text: "x", ts: "1795525397.469469", channel: { id: "C1", name: "dev" } };
    const parent = compactMatch({
      ...base,
      permalink: "https://x.slack.com/archives/C1/p1795525397469469?thread_ts=1795525397.469469",
    });
    const plain = compactMatch({ ...base, permalink: "https://x.slack.com/archives/C1/p1795525397469469" });
    expect(parent.thread_ts).toBeNull();
    expect(plain.thread_ts).toBeNull();
    expect(plain).not.toHaveProperty("files");
  });
});
