import { describe, expect, it } from "vitest";
import { countWeekdays, formatIsoDate, parseIsoDate } from "./dates";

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

describe("countWeekdays", () => {
  it("includes the first and the last day", () => {
    expect(countWeekdays("2025-03-03", "2025-03-07")).toBe(5);
    expect(countWeekdays("2025-03-05", "2025-03-05")).toBe(1);
  });

  it("skips Saturdays and Sundays", () => {
    expect(countWeekdays("2025-03-07", "2025-03-10")).toBe(2);
    expect(countWeekdays("2025-03-08", "2025-03-09")).toBe(0);
    expect(countWeekdays("2025-02-24", "2025-03-21")).toBe(20);
  });

  it("counts across a daylight saving change and a leap day", () => {
    expect(countWeekdays("2025-03-28", "2025-04-04")).toBe(6);
    expect(countWeekdays("2024-02-26", "2024-03-01")).toBe(5);
  });

  it("rejects a range that ends before it starts", () => {
    expect(() => countWeekdays("2025-03-10", "2025-03-07")).toThrow(RangeError);
  });
});
