import { describe, expect, it } from "vitest";

import { cn, getScoreBgColor, getScoreColor, getSeverityColor } from "@/lib/utils";

describe("cn", () => {
  it("joins class names", () => {
    expect(cn("px-2", "py-1")).toBe("px-2 py-1");
  });

  it("drops falsy and conditional values", () => {
    const hidden = false;
    expect(cn("base", hidden && "hidden", null, undefined, { active: true, disabled: false })).toBe(
      "base active",
    );
  });

  it("lets later Tailwind classes win over conflicting earlier ones", () => {
    expect(cn("px-2 text-sm", "px-4")).toBe("text-sm px-4");
    expect(cn("bg-red-500", ["bg-blue-500"])).toBe("bg-blue-500");
  });

  it("returns an empty string with no input", () => {
    expect(cn()).toBe("");
  });
});

describe("score and severity colours", () => {
  it("maps scores to colour bands at the 8 and 5 boundaries", () => {
    expect(getScoreColor(8)).toBe("text-green-500");
    expect(getScoreColor(7)).toBe("text-amber-500");
    expect(getScoreColor(5)).toBe("text-amber-500");
    expect(getScoreColor(4)).toBe("text-red-500");
    expect(getScoreBgColor(9)).toContain("bg-green-500/10");
    expect(getScoreBgColor(1)).toContain("bg-red-500/10");
  });

  it("maps each severity to its colour", () => {
    expect(getSeverityColor("critical")).toContain("text-red-500");
    expect(getSeverityColor("warning")).toContain("text-amber-500");
    expect(getSeverityColor("info")).toContain("text-blue-500");
  });
});
