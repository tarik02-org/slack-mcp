/** Seeds `AddressedToMe` thread memory from the subscriber's recent messages (`search.messages`). */
import * as DateTime from "effect/DateTime";

import type { ThreadMemory } from "./subscription.ts";

export interface SearchMatch {
  readonly channelId: string | undefined;
  readonly ts: string | undefined;
  readonly permalink: string | undefined;
}

const capacity = 500;

/** The thread each message belongs to: the permalink's `thread_ts` for replies, else its own `ts`. */
export const threadsFromMatches = (matches: ReadonlyArray<SearchMatch>): ThreadMemory => {
  const keys: Array<string> = [];
  for (const match of matches) {
    if (match.channelId === undefined || match.ts === undefined) {
      continue;
    }
    const threadTs =
      match.permalink !== undefined && URL.canParse(match.permalink)
        ? new URL(match.permalink).searchParams.get("thread_ts")
        : null;
    const key = `${match.channelId}:${threadTs ?? match.ts}`;
    if (!keys.includes(key)) {
      keys.push(key);
    }
  }
  return keys.slice(0, capacity);
};

/** The `search.messages` query for the user's messages since `days` before `now`. */
export const backfillQuery = (userId: string, days: number, now: number) => {
  // `after:` excludes its own day, so the window starts a day earlier.
  const since = DateTime.formatIsoDate(DateTime.subtract(DateTime.makeUnsafe(now), { days: days + 1 }));
  return `from:<@${userId}> after:${since}`;
};
