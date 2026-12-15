import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";

export interface DirectoryMember {
  readonly id: string;
  /** The username (handle). */
  readonly name: string;
  readonly displayName: string;
  readonly realName: string;
  readonly title: string;
  readonly isBot: boolean;
}

export interface Directory {
  /** Handle → member ids, for mention rewriting. */
  readonly handles: ReadonlyMap<string, ReadonlySet<string>>;
  readonly members: ReadonlyArray<DirectoryMember>;
}

/** Workspace members per user token (`users.list`, cached), for mentions and user search. */
export class MemberDirectory extends Context.Service<
  MemberDirectory,
  {
    /** Empty when Slack cannot be asked: mentions then stay as written. */
    readonly forToken: (userToken: Redacted.Redacted) => Effect.Effect<Directory>;
  }
>()("@slack-mcp/server/MemberDirectory") {}
