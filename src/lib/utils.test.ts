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

describe("cn with this app's own theme names", () => {
  it("keeps the code size next to a colour, and lets sizes replace each other", () => {
    expect(cn("text-code text-muted-foreground")).toBe("text-code text-muted-foreground");
    expect(cn("text-sm", "text-code")).toBe("text-code");
    expect(cn("text-code", "text-md")).toBe("text-md");
    expect(cn("text-foreground", "text-code-comment")).toBe("text-code-comment");
  });

  it("lets a shadow be removed again", () => {
    expect(cn("shadow-popover", "shadow-none")).toBe("shadow-none");
  });
});

describe("score and severity colours", () => {
  it("maps scores to colour bands at the 8 and 5 boundaries", () => {
    expect(getScoreColor(8)).toBe("text-pass");
    expect(getScoreColor(7)).toBe("text-warning");
    expect(getScoreColor(5)).toBe("text-warning");
    expect(getScoreColor(4)).toBe("text-critical");
    expect(getScoreBgColor(9)).toContain("border-pass/40");
    expect(getScoreBgColor(1)).toContain("bg-critical-surface");
  });

  it("maps each severity to its colour", () => {
    expect(getSeverityColor("critical")).toContain("text-critical");
    expect(getSeverityColor("warning")).toContain("text-warning");
    expect(getSeverityColor("info")).toContain("text-info");
  });

  it("uses theme tokens only, so both themes keep their contrast", () => {
    const classes = [
      ...(["critical", "warning", "info"] as const).map(getSeverityColor),
      ...[1, 5, 8].flatMap((score) => [getScoreColor(score), getScoreBgColor(score)]),
    ].join(" ");
    expect(classes).not.toMatch(/-\d{2,3}\b(?!\/)/);
  });
});
