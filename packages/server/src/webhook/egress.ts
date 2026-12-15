/**
 * Which webhook targets the server may connect to. The caller resolves the host and passes each
 * address; the connection must then go to the address that was allowed, so a second DNS answer
 * cannot redirect it (DNS rebinding).
 */
import type { EgressRule } from "../config/schema.ts";

export interface Address {
  readonly version: 4 | 6;
  readonly value: bigint;
}

interface Cidr {
  readonly version: 4 | 6;
  readonly base: bigint;
  readonly prefix: number;
}

const parseIpv4 = (text: string): bigint | undefined => {
  const parts = text.split(".");
  if (parts.length !== 4 || !parts.every((part) => /^(0|[1-9][0-9]{0,2})$/.test(part) && Number(part) <= 255)) {
    return undefined;
  }
  return parts.reduce((value, part) => (value << 8n) | BigInt(part), 0n);
};

/** The colon-separated groups of one side of `::`. */
const groupsOf = (part: string | undefined) =>
  part === undefined || part === "" ? [] : part.replace(/:$/, "").split(":");

const parseIpv6 = (text: string): bigint | undefined => {
  const bare = text.replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  // An embedded IPv4 tail (`::ffff:10.0.0.1`) counts as the last two groups.
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(bare);
  const v4 = tail?.[1] === undefined ? undefined : parseIpv4(tail[1]);
  if (tail !== null && v4 === undefined) {
    return undefined;
  }
  const head = v4 === undefined ? bare : bare.slice(0, bare.length - (tail?.[1]?.length ?? 0));
  const halves = head.split("::");
  if (halves.length > 2) {
    return undefined;
  }
  const left = groupsOf(halves[0]);
  const right = groupsOf(halves[1]);
  const needed = v4 === undefined ? 8 : 6;
  const missing = needed - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || missing < 0 || (halves.length === 2 && missing < 1)) {
    return undefined;
  }
  const groups = [...left, ...Array.from({ length: halves.length === 2 ? missing : 0 }, () => "0"), ...right];
  if (!groups.every((group) => /^[0-9a-fA-F]{1,4}$/.test(group))) {
    return undefined;
  }
  const value = groups.reduce((acc, group) => (acc << 16n) | BigInt(Number.parseInt(group, 16)), 0n);
  return v4 === undefined ? value : (value << 32n) | v4;
};

export const parseAddress = (text: string): Address | undefined => {
  const v4 = parseIpv4(text);
  if (v4 !== undefined) {
    return { version: 4, value: v4 };
  }
  const v6 = parseIpv6(text);
  return v6 === undefined ? undefined : { version: 6, value: v6 };
};

const parseCidr = (text: string): Cidr | undefined => {
  const [base, prefixText] = text.split("/");
  const address = base === undefined ? undefined : parseAddress(base);
  if (address === undefined) {
    return undefined;
  }
  const bits = address.version === 4 ? 32 : 128;
  const prefix = prefixText === undefined ? bits : Number(prefixText);
  return Number.isInteger(prefix) && prefix >= 0 && prefix <= bits
    ? { version: address.version, base: address.value, prefix }
    : undefined;
};

const contains = (cidr: Cidr, address: Address) => {
  if (cidr.version !== address.version) {
    return false;
  }
  const shift = BigInt((cidr.version === 4 ? 32 : 128) - cidr.prefix);
  return address.value >> shift === cidr.base >> shift;
};

const cidrs = (list: ReadonlyArray<string>) => list.flatMap((text) => parseCidr(text) ?? []);

/** Private, loopback, link-local (cloud metadata), shared, documentation, multicast, and reserved ranges. */
const blocked = cidrs([
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/4",
  "240.0.0.0/4",
  "::/128",
  "::1/128",
  "64:ff9b::/96",
  "64:ff9b:1::/48",
  "100::/64",
  "2001:db8::/32",
  "fc00::/7",
  "fe80::/10",
  "ff00::/8",
]);

const mappedIpv4 = parseCidr("::ffff:0.0.0.0/96");

/** The address an IPv4-mapped IPv6 address stands for, so its v4 range decides. */
const unmap = (address: Address): Address =>
  mappedIpv4 !== undefined && contains(mappedIpv4, address)
    ? { version: 4, value: address.value & 0xffffffffn }
    : address;

export const isBlockedAddress = (address: Address) => {
  const effective = unmap(address);
  return blocked.some((cidr) => contains(cidr, effective));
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
  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const matching = rules.filter((rule) => {
    if ("host" in rule) {
      return rule.host.toLowerCase() === hostname;
    }
    const cidr = parseCidr(rule.cidr);
    return cidr !== undefined && contains(cidr, unmap(parsed));
  });
  if (url.protocol !== "https:" && !(url.protocol === "http:" && matching.some((rule) => rule.allowHttp))) {
    return { _tag: "Denied", reason: "InsecureScheme" };
  }
  if (isBlockedAddress(parsed) && matching.length === 0) {
    return { _tag: "Denied", reason: "BlockedAddress" };
  }
  return { _tag: "Allowed" };
};
