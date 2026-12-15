import { describe, expect, it } from "@effect/vitest";

import { isPublicChannel } from "./visibility.ts";

describe("public search results", () => {
  it("keeps public channels only", () => {
    expect(isPublicChannel({ is_private: false })).toBe(true);
    expect(isPublicChannel({})).toBe(true);
    expect(isPublicChannel({ is_private: true })).toBe(false);
    expect(isPublicChannel({ is_im: true })).toBe(false);
    expect(isPublicChannel({ is_mpim: true })).toBe(false);
    expect(isPublicChannel({ is_group: true })).toBe(false);
    expect(isPublicChannel(undefined)).toBe(false);
  });
});
