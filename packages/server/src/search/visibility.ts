/**
 * Which search results are public. `search.messages` has no public-only mode, so `search_messages`
 * filters its matches by the channel each one is in (Slack's Real-time Search API offers the split natively).
 */
export interface MatchChannel {
  readonly is_private?: boolean;
  readonly is_im?: boolean;
  readonly is_mpim?: boolean;
  readonly is_group?: boolean;
}

/** A public channel: not private, not a DM, not a group DM. A match without channel facts is not public. */
export const isPublicChannel = (channel: MatchChannel | undefined) =>
  channel !== undefined &&
  channel.is_private !== true &&
  channel.is_im !== true &&
  channel.is_mpim !== true &&
  channel.is_group !== true;
