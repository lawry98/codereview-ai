import { describe, expect, it } from "vitest";

import { getClientIdentifier } from "./rate-limit";

describe("getClientIdentifier", () => {
  it("prefers the first x-forwarded-for entry", () => {
    const headers = new Headers({
      "x-forwarded-for": " 203.0.113.7 , 10.0.0.1",
      "x-real-ip": "198.51.100.2",
      "cf-connecting-ip": "192.0.2.9",
    });
    expect(getClientIdentifier(headers)).toBe("203.0.113.7");
  });

  it("falls back to x-real-ip, then cf-connecting-ip", () => {
    expect(
      getClientIdentifier(new Headers({ "x-real-ip": "198.51.100.2", "cf-connecting-ip": "192.0.2.9" })),
    ).toBe("198.51.100.2");
    expect(getClientIdentifier(new Headers({ "cf-connecting-ip": "192.0.2.9" }))).toBe("192.0.2.9");
  });

  it("returns 'unknown-ip' when no header is present", () => {
    expect(getClientIdentifier(new Headers())).toBe("unknown-ip");
  });
});
