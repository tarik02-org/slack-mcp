import { describe, expect, it } from "@effect/vitest";

import { admitted } from "./access.ts";

const me = { teamId: "T1", userId: "U1" };

describe("access", () => {
  it("admits everyone without an access section, or with empty lists", () => {
    expect(admitted(undefined, me)).toBe(true);
    expect(admitted({ teams: [], users: [] }, me)).toBe(true);
  });

  it("admits only the listed workspaces", () => {
    expect(admitted({ teams: ["T1"], users: [] }, me)).toBe(true);
    expect(admitted({ teams: ["T2"], users: [] }, me)).toBe(false);
  });

  it("admits only the listed users, and only within the listed workspaces when both are set", () => {
    expect(admitted({ teams: [], users: ["U1"] }, me)).toBe(true);
    expect(admitted({ teams: [], users: ["U2"] }, me)).toBe(false);
    expect(admitted({ teams: ["T2"], users: ["U1"] }, me)).toBe(false);
  });
});
