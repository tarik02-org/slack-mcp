import * as Credential from "@slack-mcp/slack/credential";
import { SlackClientLive } from "@slack-mcp/slack/client-live";
import * as Users from "@slack-mcp/slack/web/users";
import * as Cache from "effect/Cache";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";

import { ServerConfig } from "../config/ServerConfig.ts";
import { MemberDirectory } from "./MemberDirectory.ts";
import type { Directory, DirectoryMember } from "./MemberDirectory.ts";
import { directoryOf } from "./rewrite.ts";

/** 200 members per page; larger workspaces resolve only the members read so far. */
const maxPages = 25;

export const makeMemberDirectory = Effect.fn("makeMemberDirectory")(function* () {
  const config = yield* ServerConfig;
  const http = yield* HttpClient.HttpClient;

  const fetchMembers = Effect.fn("MemberDirectory.fetch")(function* () {
    const members: Array<DirectoryMember> = [];
    let cursor: string | undefined;
    for (let page = 0; page < maxPages; page++) {
      const answer = yield* Users.list({ limit: 200, ...(cursor === undefined ? {} : { cursor }) });
      for (const member of answer.members) {
        if (member.id === undefined || member.deleted === true) {
          continue;
        }
        members.push({
          id: member.id,
          name: member.name ?? "",
          displayName: member.profile?.display_name ?? "",
          realName: member.profile?.real_name ?? member.real_name ?? "",
          title: member.profile?.title ?? "",
          isBot: member.is_bot === true,
        });
      }
      cursor = answer.response_metadata?.next_cursor;
      if (cursor === undefined || cursor === "") {
        break;
      }
    }
    const handles = directoryOf(
      members.map((member) => ({
        id: member.id,
        names: [member.name, member.displayName].filter((name) => name !== ""),
      })),
    );
    return { handles, members } satisfies Directory;
  });

  const cache = yield* Cache.makeWith(
    (token: Redacted.Redacted) =>
      fetchMembers().pipe(
        Effect.provide(
          SlackClientLive({
            credential: Credential.Credential.UserToken({ token }),
            apiUrl: config.server.slackApiUrl,
          }),
        ),
        Effect.provideService(HttpClient.HttpClient, http),
      ),
    {
      capacity: 500,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.minutes(10) : Duration.minutes(1)),
    },
  );

  const forToken = Effect.fn("MemberDirectory.forToken")(
    function* (userToken: Redacted.Redacted) {
      return yield* Cache.get(cache, userToken);
    },
    Effect.catch((error) =>
      Effect.logWarning("users.list failed; mentions stay as written").pipe(
        Effect.annotateLogs({ error: error._tag }),
        Effect.as<Directory>({ handles: new Map(), members: [] }),
      ),
    ),
  );

  return MemberDirectory.of({ forToken });
});

export const MemberDirectoryLive = Layer.effect(MemberDirectory, makeMemberDirectory());
