import { describe, expect, it } from "@effect/vitest";

import { decide } from "./egress.ts";

const allowed = { _tag: "Allowed" };
const denied = (reason: string) => ({ _tag: "Denied", reason });
const https = new URL("https://hooks.example.com/slack");

describe("webhook egress", () => {
  it("allows https to public addresses", () => {
    expect(decide(https, "93.184.216.34", [])).toEqual(allowed);
    expect(decide(https, "2606:2800:220:1:248:1893:25c8:1946", [])).toEqual(allowed);
  });

  it("blocks private, loopback, link-local and metadata addresses", () => {
    for (const address of [
      "10.1.2.3",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.10",
      "127.0.0.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "::",
      "fe80::1",
      "fd00:ec2::254",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "64:ff9b::a9fe:a9fe",
    ]) {
      expect([address, decide(https, address, [])]).toEqual([address, denied("BlockedAddress")]);
    }
  });

  it("does not block the neighbours of private ranges", () => {
    expect(decide(https, "172.32.0.1", [])).toEqual(allowed);
    expect(decide(https, "11.0.0.1", [])).toEqual(allowed);
    expect(decide(https, "192.169.0.1", [])).toEqual(allowed);
  });

  it("refuses plain http unless a matching rule allows it", () => {
    const http = new URL("http://t3-gateway.lan:8080/hook");
    expect(decide(http, "93.184.216.34", [])).toEqual(denied("InsecureScheme"));
    expect(decide(http, "192.168.1.20", [{ cidr: "192.168.1.0/24", allowHttp: false }])).toEqual(
      denied("InsecureScheme"),
    );
    expect(decide(http, "192.168.1.20", [{ cidr: "192.168.1.0/24", allowHttp: true }])).toEqual(allowed);
    expect(decide(http, "192.168.1.20", [{ host: "T3-Gateway.lan", allowHttp: true }])).toEqual(allowed);
  });

  it("admits a blocked address only through a rule that matches it", () => {
    const rules = [{ cidr: "192.168.1.0/24", allowHttp: false }];
    expect(decide(https, "192.168.1.20", rules)).toEqual(allowed);
    expect(decide(https, "192.168.2.20", rules)).toEqual(denied("BlockedAddress"));
  });

  it("rejects what is not an address", () => {
    expect(decide(https, "hooks.example.com", [])).toEqual(denied("InvalidAddress"));
    expect(decide(https, "1.2.3.256", [])).toEqual(denied("InvalidAddress"));
    expect(decide(https, "1:2:3:4:5:6:7:8:9", [])).toEqual(denied("InvalidAddress"));
  });
});
