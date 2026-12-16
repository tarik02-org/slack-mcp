import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";
import { decideUrl } from "@slack-mcp/core/webhook/egress";

/**
 * CIMD metadata documents with `fetch`: the URL check (`decideUrl`) first, never following
 * redirects. Request-scoped hosts cannot pin an address; their network keeps private ranges out.
 */
export const fetchClientMetadataResource: ClientMetadataResourceFetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  const decision = decideUrl(url, []);
  if (decision._tag === "Denied") {
    return Promise.reject(new Error(`client metadata URL refused (${decision.reason})`));
  }
  return fetch(input, { ...init, redirect: "manual" });
};
