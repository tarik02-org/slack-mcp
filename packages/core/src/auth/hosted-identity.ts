/**
 * Hosted sign-in: Better Auth wants an email for every user. Slack OAuth requests
 * `users:read.email`; a workspace that hides emails gets a synthetic, undeliverable address.
 */

/** Scopes every hosted sign-in requests on top of the app's `userScopes`. */
export const identityScopes: ReadonlyArray<string> = ["users:read", "users:read.email"];

/** The app's user scopes with the identity scopes added once each. */
export const signInScopes = (userScopes: ReadonlyArray<string>) => [...new Set([...userScopes, ...identityScopes])];

/** The Better Auth email of a Slack user: their address, else `<user>@<team>.slack.invalid` (RFC 2606). */
export const accountEmail = (
  identity: { readonly teamId: string; readonly userId: string },
  email: string | undefined,
) =>
  email !== undefined && email.trim() !== ""
    ? email.trim().toLowerCase()
    : `${identity.userId.toLowerCase()}@${identity.teamId.toLowerCase()}.slack.invalid`;
