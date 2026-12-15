/** The schema migrations, in order; every runtime runs these with its own migrator. */
import webhooks from "./migrations/0001_webhooks.ts";
import subscriptions from "./migrations/0002_subscriptions.ts";
import hosted from "./migrations/0003_hosted.ts";

export const migrations = {
  "0001_webhooks": webhooks,
  "0002_subscriptions": subscriptions,
  "0003_hosted": hosted,
};
