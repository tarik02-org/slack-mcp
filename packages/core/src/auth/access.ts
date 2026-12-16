import type { Access } from "../config/schema.ts";
import type { SlackIdentity } from "./principal.ts";

/** Whether `access` admits the Slack user: their workspace when `teams` is set, and them when `users` is. */
export const admitted = (access: Access | undefined, identity: Pick<SlackIdentity, "teamId" | "userId">) =>
  access === undefined ||
  ((access.teams.length === 0 || access.teams.includes(identity.teamId)) &&
    (access.users.length === 0 || access.users.includes(identity.userId)));
