import { describe, expect, it } from "@effect/vitest";

import { accountEmail, signInScopes } from "./hosted-identity.ts";

describe("hosted identity", () => {
  it("uses the Slack email when the workspace shares it", () => {
    expect(accountEmail({ teamId: "T1", userId: "U1" }, " Taras@Example.com ")).toBe("taras@example.com");
  });

  it("falls back to a synthetic .invalid address", () => {
    expect(accountEmail({ teamId: "T0ABC", userId: "U0XYZ" }, undefined)).toBe("u0xyz@t0abc.slack.invalid");
    expect(accountEmail({ teamId: "T0ABC", userId: "U0XYZ" }, "")).toBe("u0xyz@t0abc.slack.invalid");
  });

  it("requests users:read.email once, on top of the app's scopes", () => {
    expect(signInScopes(["chat:write", "users:read"])).toEqual(["chat:write", "users:read", "users:read.email"]);
  });
});
