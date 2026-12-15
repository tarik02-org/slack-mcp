import { describe, expect, it } from "@effect/vitest";

import { backfillQuery, threadsFromMatches } from "./backfill.ts";

const reply = (ts: string) => ({
  channelId: "C1",
  ts,
  permalink: "https://acme.slack.com/archives/C1/p1?thread_ts=100.000",
});

describe("addressed_to_me backfill", () => {
  it("follows the thread of a reply and the thread a top-level message may start", () => {
    expect(
      threadsFromMatches([
        {
          channelId: "C1",
          ts: "200.000",
          permalink: "https://acme.slack.com/archives/C1/p200000?thread_ts=100.000&cid=C1",
        },
        { channelId: "C2", ts: "300.000", permalink: "https://acme.slack.com/archives/C2/p300000" },
      ]),
    ).toEqual(["C1:100.000", "C2:300.000"]);
  });

  it("keeps each thread once and skips matches without a channel or ts", () => {
    expect(
      threadsFromMatches([
        reply("201.000"),
        reply("202.000"),
        { channelId: undefined, ts: "1.0", permalink: undefined },
      ]),
    ).toEqual(["C1:100.000"]);
  });

  it("searches the user's messages over the window, a day wider for `after:`", () => {
    expect(backfillQuery("U1", 7, Date.UTC(2026, 11, 15, 12))).toBe("from:<@U1> after:2026-12-07");
  });
});
