import { readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { listDemoExamples } from "../demo/catalog";
import { AGENT_ID_PATTERN } from "../events";
import { FINDING_CATEGORIES } from "../review/schema";
import { UNTRUSTED_CONTENT_TAG } from "../untrusted";
import { buildAgentSystemPrompt } from "./prompt";
import {
  focusCategoriesLine,
  FOCUS_CATEGORIES_LABEL,
  isSpecialistId,
  MULTI_AGENT_SHARES,
  SPECIALIST_IDS,
  SPECIALISTS,
  specialistById,
  splitRunLimits,
} from "./specialists";
import { DEFAULT_AGENT_LIMITS, HARD_AGENT_LIMITS, resolveAgentLimits, type AgentLimits } from "./types";

describe("specialist roster", () => {
  it("lists the four specialists in roster order with their labels and categories", () => {
    expect(SPECIALIST_IDS).toEqual(["security", "correctness", "performance", "maintainability"]);
    expect(SPECIALISTS.map(({ id, label, categories }) => ({ id, label, categories }))).toEqual([
      { id: "security", label: "Security", categories: ["security"] },
      { id: "correctness", label: "Correctness", categories: ["bug"] },
      { id: "performance", label: "Performance", categories: ["performance"] },
      { id: "maintainability", label: "Maintainability", categories: ["best_practice", "refactoring"] },
    ]);
  });

  it("partitions the five finding categories: each belongs to exactly one specialist", () => {
    const owned = SPECIALISTS.flatMap((specialist) => specialist.categories);
    expect([...owned].sort()).toEqual([...FINDING_CATEGORIES].sort());
    for (const category of FINDING_CATEGORIES) {
      expect(SPECIALISTS.filter((specialist) => specialist.categories.includes(category))).toHaveLength(1);
    }
  });

  it("is frozen, entries and category lists included", () => {
    expect(Object.isFrozen(SPECIALISTS)).toBe(true);
    for (const specialist of SPECIALISTS) {
      expect(Object.isFrozen(specialist)).toBe(true);
      expect(Object.isFrozen(specialist.categories)).toBe(true);
    }
    expect(Object.isFrozen(MULTI_AGENT_SHARES)).toBe(true);
  });

  it("uses ids that are valid agent ids (step_started.agent)", () => {
    for (const id of SPECIALIST_IDS) expect(AGENT_ID_PATTERN.test(id)).toBe(true);
  });

  it("looks specialists up by id and rejects other ids", () => {
    for (const specialist of SPECIALISTS) {
      expect(isSpecialistId(specialist.id)).toBe(true);
      expect(specialistById(specialist.id)).toBe(specialist);
    }
    for (const id of ["", "Security", "verifier", "security/", "bug", "toString", "constructor"]) {
      expect(isSpecialistId(id)).toBe(false);
      expect(specialistById(id)).toBeNull();
    }
  });
});

describe("specialist focus", () => {
  it("ends each focus with its own categories line", () => {
    for (const specialist of SPECIALISTS) {
      const lines = specialist.focus.split("\n");
      expect(lines.at(-1)).toBe(focusCategoriesLine(specialist.categories));
      expect(lines.at(-1)).toBe(`Use categories: ${specialist.categories.join(", ")}.`);
      expect(specialist.focus.endsWith(`\n${FOCUS_CATEGORIES_LABEL} ${specialist.categories.join(", ")}.`)).toBe(true);
      // The categories line is the only one, and the only line break separates it from the prose.
      expect(specialist.focus.split(FOCUS_CATEGORIES_LABEL)).toHaveLength(2);
      expect(lines).toHaveLength(2);
      expect(lines[0].trim().length).toBeGreaterThan(40);
    }
  });

  it("holds no injected headings, control characters or fence tags", () => {
    for (const specialist of SPECIALISTS) {
      for (const line of specialist.focus.split("\n")) {
        expect(line.trimStart().startsWith("#")).toBe(false);
        expect(line).toBe(line.trim());
      }
      expect(specialist.focus).not.toContain("## ");
      expect(specialist.focus).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f\u2028\u2029]/);
      expect(specialist.focus).not.toContain("<");
      expect(specialist.focus).not.toContain(UNTRUSTED_CONTENT_TAG);
    }
  });

  it("contains no demo or eval case data (bias guard)", () => {
    const caseIds = readdirSync(join(process.cwd(), "evals", "cases"));
    const demos = listDemoExamples();
    expect(caseIds.length).toBeGreaterThan(0);
    expect(demos.length).toBeGreaterThan(0);
    const banned = [...caseIds, ...demos.flatMap((demo) => [demo.slug, demo.title])].map((text) => text.toLowerCase());
    for (const specialist of SPECIALISTS) {
      const focus = specialist.focus.toLowerCase();
      for (const text of banned) expect(focus).not.toContain(text);
    }
  });

  it("puts each focus into the system prompt's Focus section, categories line on its own line", () => {
    for (const hasDiff of [true, false]) {
      for (const specialist of SPECIALISTS) {
        const system = buildAgentSystemPrompt({ hasDiff, limits: DEFAULT_AGENT_LIMITS, focus: specialist.focus });
        expect(system).toContain(specialist.focus);
        const lines = system.split("\n");
        const focusStart = lines.indexOf("## Focus");
        expect(focusStart).toBeGreaterThan(0);
        const nextHeading = lines.findIndex((line, index) => index > focusStart && line.startsWith("## "));
        const section = lines.slice(focusStart + 1, nextHeading);
        expect(section).toContain(focusCategoriesLine(specialist.categories));
        // The focus adds no section of its own: the same headings as any other focused prompt.
        const headings = lines.filter((line) => line.startsWith("## "));
        const plain = buildAgentSystemPrompt({ hasDiff, limits: DEFAULT_AGENT_LIMITS, focus: "anything" });
        expect(headings).toEqual(plain.split("\n").filter((line) => line.startsWith("## ")));
      }
    }
  });
});

describe("splitRunLimits", () => {
  it("splits the default limits: 75,000 tokens and 132,000 ms per specialist, a 100,000-token pool", () => {
    const split = splitRunLimits(DEFAULT_AGENT_LIMITS, SPECIALISTS.length, { sandbox: false });
    expect(split).toEqual({
      specialist: { ...DEFAULT_AGENT_LIMITS, maxTotalTokens: 75_000, maxWallTimeMs: 132_000 },
      verifierTokenPool: 100_000,
      specialistWallMs: 132_000,
      verifyEndMs: 240_000,
      sandboxEndMs: 240_000,
    });
  });

  it("ends the verifier at 75% of the wall time when a sandbox stage follows", () => {
    const split = splitRunLimits(DEFAULT_AGENT_LIMITS, 4, { sandbox: true });
    expect(split.verifyEndMs).toBe(180_000);
    expect(split.sandboxEndMs).toBe(240_000);
    expect(split.specialistWallMs).toBe(132_000);
    expect(split.specialist.maxTotalTokens).toBe(75_000);
    expect(split.verifierTokenPool).toBe(100_000);
  });

  it("keeps every other limit and passes resolveAgentLimits unchanged", () => {
    const limits = resolveAgentLimits({ maxSteps: 7, maxFindings: 12, maxFileReads: 50, maxTotalTokens: 99_999 });
    for (const sandbox of [false, true]) {
      const { specialist } = splitRunLimits(limits, 4, { sandbox });
      expect(resolveAgentLimits(specialist)).toEqual(specialist);
      expect({ ...specialist, maxTotalTokens: 0, maxWallTimeMs: 0 }).toEqual({
        ...limits,
        maxTotalTokens: 0,
        maxWallTimeMs: 0,
      });
      expect(specialist.maxTotalTokens).toBe(Math.floor((0.75 * 99_999) / 4));
    }
  });

  it("gives specialist shares plus the pool equal to maxTotalTokens", () => {
    const totals = [4, 5, 7, 10, 99, 1_000, 99_999, 123_457, 400_000, 799_999, 800_000];
    for (const maxTotalTokens of totals) {
      for (const count of [1, 2, 3, 4, 5, 7]) {
        if (maxTotalTokens < count) continue;
        const limits = resolveAgentLimits({ maxTotalTokens });
        const split = splitRunLimits(limits, count, { sandbox: false });
        expect(count * split.specialist.maxTotalTokens + split.verifierTokenPool).toBe(maxTotalTokens);
        expect(split.specialist.maxTotalTokens).toBe(Math.max(1, Math.floor((0.75 * maxTotalTokens) / count)));
        expect(split.verifierTokenPool).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it("floors tiny limits to at least 1 and never makes the pool negative", () => {
    const tiny = resolveAgentLimits({ maxTotalTokens: 1, maxWallTimeMs: 1 });
    for (const sandbox of [false, true]) {
      const split = splitRunLimits(tiny, 4, { sandbox });
      expect(split.specialist.maxTotalTokens).toBe(1);
      expect(split.specialist.maxWallTimeMs).toBe(1);
      expect(split.specialistWallMs).toBe(1);
      expect(split.verifierTokenPool).toBe(0);
      expect(split.verifyEndMs).toBe(1);
      expect(split.sandboxEndMs).toBe(1);
      expect(resolveAgentLimits(split.specialist)).toEqual(split.specialist);
    }
    const small = splitRunLimits(resolveAgentLimits({ maxTotalTokens: 5 }), 4, { sandbox: false });
    expect(small.specialist.maxTotalTokens).toBe(1);
    expect(small.verifierTokenPool).toBe(1);
  });

  it("orders the deadlines: specialists <= verifier <= sandbox = wall time", () => {
    const walls = [1, 2, 3, 4, 5, 19, 20, 21, 99, 1_000, 239_999, 240_000, 480_000];
    for (const maxWallTimeMs of walls) {
      for (const sandbox of [false, true]) {
        const split = splitRunLimits(resolveAgentLimits({ maxWallTimeMs }), 4, { sandbox });
        expect(split.specialistWallMs).toBe(Math.max(1, Math.floor(0.55 * maxWallTimeMs)));
        expect(split.specialist.maxWallTimeMs).toBe(split.specialistWallMs);
        expect(split.specialistWallMs).toBeLessThanOrEqual(split.verifyEndMs);
        expect(split.verifyEndMs).toBeLessThanOrEqual(split.sandboxEndMs);
        expect(split.sandboxEndMs).toBe(maxWallTimeMs);
        expect(split.verifyEndMs).toBe(sandbox ? Math.max(1, Math.floor(0.75 * maxWallTimeMs)) : maxWallTimeMs);
      }
    }
  });

  it("resolves unresolved limits first (clamped to the hard caps), without mutating its input", () => {
    const raw = { ...DEFAULT_AGENT_LIMITS, maxTotalTokens: Infinity, maxWallTimeMs: 10_000_000 } as AgentLimits;
    const copy = { ...raw };
    const split = splitRunLimits(raw, 4, { sandbox: false });
    expect(raw).toEqual(copy);
    expect(split.specialist.maxTotalTokens).toBe(Math.floor((0.75 * HARD_AGENT_LIMITS.maxTotalTokens) / 4));
    expect(split.sandboxEndMs).toBe(HARD_AGENT_LIMITS.maxWallTimeMs);
    expect(split.specialist).not.toBe(raw);
  });

  it("rejects a specialist count that is not a positive integer", () => {
    for (const count of [0, -1, 1.5, Number.NaN, Infinity]) {
      expect(() => splitRunLimits(DEFAULT_AGENT_LIMITS, count, { sandbox: false })).toThrow(RangeError);
    }
  });
});
