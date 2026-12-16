/**
 * Which webhook targets the server may connect to. Address parsing and the IANA special-purpose
 * ranges come from `ipaddr.js`.
 */
import ipaddr from "ipaddr.js";

import type { EgressRule } from "../config/schema.ts";

export type Address = ipaddr.IPv4 | ipaddr.IPv6;

const unbracket = (host: string) => host.replace(/^\[|\]$/g, "");

/** The address, with an IPv4-mapped IPv6 address read as the IPv4 address it stands for. */
export const parseAddress = (text: string): Address | undefined => {
  const bare = unbracket(text);
  if (!ipaddr.isValid(bare)) {
    return undefined;
  }
  const address = ipaddr.parse(bare);
  return address instanceof ipaddr.IPv6 && address.isIPv4MappedAddress() ? address.toIPv4Address() : address;
};

/**
 * Anything but ordinary unicast is refused: private, loopback, link-local (incl. cloud metadata),
 * CGNAT, documentation, benchmarking, multicast, reserved, unique-local, NAT64 and 6to4/Teredo.
 */
export const isBlockedAddress = (address: Address) => address.range() !== "unicast";

const matchesCidr = (cidr: string, address: Address) => {
  if (!ipaddr.isValidCIDR(cidr)) {
    return false;
  }
  const range = ipaddr.parseCIDR(cidr);
  return range[0].kind() === address.kind() && address.match(range);
};

const matchingRules = (hostname: string, address: Address, rules: ReadonlyArray<EgressRule>) => {
  const host = unbracket(hostname).toLowerCase();
  return rules.filter((rule) => ("host" in rule ? rule.host.toLowerCase() === host : matchesCidr(rule.cidr, address)));
};

export type Decision =
  | { readonly _tag: "Allowed" }
  | { readonly _tag: "Denied"; readonly reason: "InsecureScheme" | "BlockedAddress" | "InvalidAddress" };

/**
 * Whether a webhook may connect to `address` for `url`. https to a public address is allowed; an
 * `egress.allow` rule matching the host or the address also admits blocked ranges, and plain http
 * when it sets `allowHttp`.
 */
export const decide = (url: URL, address: string, rules: ReadonlyArray<EgressRule>): Decision => {
  const parsed = parseAddress(address);
  if (parsed === undefined) {
    return { _tag: "Denied", reason: "InvalidAddress" };
  }
  const matching = matchingRules(url.hostname, parsed, rules);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && matching.some((rule) => rule.allowHttp))) {
    return { _tag: "Denied", reason: "InsecureScheme" };
  }
  if (isBlockedAddress(parsed) && matching.length === 0) {
    return { _tag: "Denied", reason: "BlockedAddress" };
  }
  return { _tag: "Allowed" };
};

/** Whether `address` may be connected to for `hostname`, the scheme aside. */
export const admits = (hostname: string, address: string, rules: ReadonlyArray<EgressRule>) => {
  const parsed = parseAddress(address);
  return parsed !== undefined && (!isBlockedAddress(parsed) || matchingRules(hostname, parsed, rules).length > 0);
};

/**
 * For runtimes that cannot resolve a host before connecting (a serverless `fetch`): IP literals get
 * the full check; a host name gets the scheme rule, and `localhost` names are refused unless allowed.
 * The platform's own network keeps private ranges out of reach there.
 */
export const decideUrl = (url: URL, rules: ReadonlyArray<EgressRule>): Decision => {
  const host = unbracket(url.hostname).toLowerCase();
  if (parseAddress(host) !== undefined) {
    return decide(url, host, rules);
  }
  const matching = rules.filter((rule) => "host" in rule && rule.host.toLowerCase() === host);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && matching.some((rule) => rule.allowHttp))) {
    return { _tag: "Denied", reason: "InsecureScheme" };
  }
  if ((host === "localhost" || host.endsWith(".localhost")) && matching.length === 0) {
    return { _tag: "Denied", reason: "BlockedAddress" };
  }
  return { _tag: "Allowed" };
};
