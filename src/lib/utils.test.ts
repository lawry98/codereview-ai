import { describe, expect, it } from "vitest";

import { cn } from "@/lib/utils";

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
