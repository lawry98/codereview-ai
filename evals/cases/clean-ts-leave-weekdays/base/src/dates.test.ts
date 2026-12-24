import { describe, expect, it } from "vitest";
import { formatIsoDate, parseIsoDate } from "./dates";

describe("parseIsoDate", () => {
  it("parses a calendar date to midnight UTC", () => {
    expect(parseIsoDate("2025-03-14").toISOString()).toBe("2025-03-14T00:00:00.000Z");
  });

  it("rejects other formats and dates that do not exist", () => {
    expect(() => parseIsoDate("14/03/2025")).toThrow(RangeError);
    expect(() => parseIsoDate("2025-02-29")).toThrow(RangeError);
  });
});

describe("formatIsoDate", () => {
  it("round-trips with parseIsoDate", () => {
    expect(formatIsoDate(parseIsoDate("2024-02-29"))).toBe("2024-02-29");
  });
});
