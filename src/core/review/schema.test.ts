import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { zodResponsesFunction, zodTextFormat } from "openai/helpers/zod";
import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";

import {
  FINDING_CATEGORIES,
  FindingSchema,
  FindingWithIdSchema,
  groupFindingsByCategory,
  LANGUAGE_IDS,
  MAX_CODE_LENGTH,
  ModelFindingSchema,
  ReviewInputSchema,
  ReviewResultSchema,
  toFinding,
  type Finding,
  type FindingWithId,
  type ModelFinding,
  type ReviewResult,
} from "./schema";
import { MAX_FINDING_TITLE_CHARS } from "./title";

const finding = (overrides: Partial<Finding> = {}): Finding => ({
  category: "bug",
  severity: "warning",
  file: null,
  line: 3,
  endLine: null,
  issue: "Off-by-one in loop bound",
  suggestion: "Use < instead of <=",
  fixedCode: "for (let i = 0; i < n; i++) {}",
  ...overrides,
});

const result = (overrides: Partial<ReviewResult> = {}): ReviewResult => ({
  summary: "One bug found.",
  overallScore: 7,
  findings: [finding()],
  improvedCode: null,
  ...overrides,
});

const messages = (value: unknown) =>
  ReviewInputSchema.safeParse(value).error?.issues.map((issue) => issue.message) ?? [];

describe("ReviewInputSchema", () => {
  it("lists the 12 supported languages", () => {
    expect(LANGUAGE_IDS).toEqual([
      "javascript",
      "typescript",
      "python",
      "java",
      "cpp",
      "go",
      "rust",
      "csharp",
      "php",
      "ruby",
      "swift",
      "kotlin",
    ]);
  });

  it.each(LANGUAGE_IDS)("accepts %s", (language) => {
    expect(ReviewInputSchema.safeParse({ code: "x = 1", language }).success).toBe(true);
  });

  it("keeps the code exactly as given (no trimming)", () => {
    const code = "\n  const a = 1;\n";
    expect(ReviewInputSchema.parse({ code, language: "typescript" }).code).toBe(code);
  });

  it("accepts code of exactly MAX_CODE_LENGTH characters", () => {
    const code = "a".repeat(MAX_CODE_LENGTH);
    expect(ReviewInputSchema.safeParse({ code, language: "python" }).success).toBe(true);
  });

  it("rejects code longer than MAX_CODE_LENGTH", () => {
    expect(MAX_CODE_LENGTH).toBe(10_000);
    expect(messages({ code: "a".repeat(MAX_CODE_LENGTH + 1), language: "python" })).toEqual([
      "Code must be 10000 characters or less",
    ]);
  });

  it.each(["", "   ", "\n\t  \n"])("rejects empty or whitespace-only code %j", (code) => {
    expect(messages({ code, language: "go" })).toEqual(["Code cannot be empty"]);
  });

  it("rejects missing or non-string code", () => {
    expect(messages({ language: "go" })).toEqual(["Code is required and must be a string"]);
    expect(messages({ code: 42, language: "go" })).toEqual(["Code is required and must be a string"]);
  });

  it("rejects unsupported or missing languages", () => {
    expect(messages({ code: "x", language: "cobol" })[0]).toMatch(/^Invalid language\. Must be one of: javascript,/);
    expect(ReviewInputSchema.safeParse({ code: "x" }).success).toBe(false);
  });
});

describe("FindingSchema / ReviewResultSchema", () => {
  it("accepts a valid result, including an empty findings list", () => {
    const titled = result({ findings: [finding({ title: "Loop runs once too often" })] });
    expect(ReviewResultSchema.parse(titled)).toEqual(titled);
    expect(ReviewResultSchema.safeParse(result({ findings: [] })).success).toBe(true);
  });

  it("accepts every category and file/line ranges", () => {
    for (const category of FINDING_CATEGORIES) {
      expect(FindingSchema.safeParse(finding({ category })).success).toBe(true);
    }
    expect(
      FindingSchema.safeParse(finding({ file: "src/a.ts", line: 10, endLine: 14 })).success,
    ).toBe(true);
    expect(FindingSchema.safeParse(finding({ line: null, fixedCode: null })).success).toBe(true);
  });

  it.each([0, 11, 7.5, "7"])("rejects overallScore %j", (overallScore) => {
    expect(ReviewResultSchema.safeParse({ ...result(), overallScore }).success).toBe(false);
  });

  it("requires nullable keys to be present (null, not omitted)", () => {
    const withoutImprovedCode: Partial<ReviewResult> = result();
    delete withoutImprovedCode.improvedCode;
    expect(ReviewResultSchema.safeParse(withoutImprovedCode).success).toBe(false);

    const withoutFixedCode: Partial<Finding> = finding();
    delete withoutFixedCode.fixedCode;
    expect(FindingSchema.safeParse(withoutFixedCode).success).toBe(false);
  });

  it("rejects bad categories, severities, line numbers and empty text", () => {
    expect(FindingSchema.safeParse({ ...finding(), category: "style" }).success).toBe(false);
    expect(FindingSchema.safeParse({ ...finding(), severity: "high" }).success).toBe(false);
    expect(FindingSchema.safeParse(finding({ line: 0 })).success).toBe(false);
    expect(FindingSchema.safeParse(finding({ line: 2.5 })).success).toBe(false);
    expect(FindingSchema.safeParse(finding({ endLine: -1 })).success).toBe(false);
    expect(FindingSchema.safeParse(finding({ issue: "" })).success).toBe(false);
    expect(ReviewResultSchema.safeParse(result({ summary: "" })).success).toBe(false);
  });

  it("strips unknown keys instead of failing", () => {
    const parsed = ReviewResultSchema.parse({ ...result(), extra: true });
    expect(parsed).not.toHaveProperty("extra");
  });

  it("is strict-compatible: every object property required, no additional properties", () => {
    const objects: Array<Record<string, unknown>> = [];
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (node === null || typeof node !== "object") return;
      const record = node as Record<string, unknown>;
      if (record.type === "object") objects.push(record);
      Object.values(record).forEach(walk);
    };
    walk(z.toJSONSchema(ReviewResultSchema));
    expect(objects).toHaveLength(2); // the result and the finding
    walk(z.toJSONSchema(ModelFindingSchema));
    expect(objects).toHaveLength(3);
    for (const object of objects) {
      const keys = Object.keys(object.properties as object).sort();
      expect([...(object.required as string[])].sort()).toEqual(keys);
      expect(object.additionalProperties).toBe(false);
    }
  });

  it("FindingWithIdSchema requires a non-empty id", () => {
    expect(FindingWithIdSchema.safeParse({ ...finding(), id: "f1" }).success).toBe(true);
    expect(FindingWithIdSchema.safeParse(finding()).success).toBe(false);
    expect(FindingWithIdSchema.safeParse({ ...finding(), id: "" }).success).toBe(false);
    expectTypeOf<FindingWithId>().toExtend<Finding & { id: string }>();
    expectTypeOf<Finding & { id: string }>().toExtend<FindingWithId>();
  });
});

describe("finding titles", () => {
  const modelFinding = (overrides: Record<string, unknown> = {}) => ({ ...finding(), title: "Off by one", ...overrides });

  it("keeps findings without a title exactly as they are", () => {
    const old = { ...finding(), id: "f1" };
    expect(JSON.stringify(FindingWithIdSchema.parse(old))).toBe(JSON.stringify(old));
    expect("title" in FindingSchema.parse(finding())).toBe(false);
  });

  it("stores a title of 1 to 80 characters between endLine and issue", () => {
    for (const title of ["x", "x".repeat(MAX_FINDING_TITLE_CHARS)]) {
      expect(FindingSchema.parse(finding({ title })).title).toBe(title);
    }
    for (const title of ["", "x".repeat(MAX_FINDING_TITLE_CHARS + 1), null, 3]) {
      expect(FindingSchema.safeParse({ ...finding(), title }).success).toBe(false);
    }
    const keys = ["category", "severity", "file", "line", "endLine", "title", "issue", "suggestion", "fixedCode"];
    expect(Object.keys(FindingSchema.shape)).toEqual(keys);
    expect(Object.keys(ModelFindingSchema.shape)).toEqual(keys);
  });

  it("never rejects model output for its title", () => {
    expect(ModelFindingSchema.parse(finding()).title).toBeNull();
    for (const title of [null, undefined, 7, ["x"], {}]) {
      expect(ModelFindingSchema.parse(modelFinding({ title })).title).toBeNull();
    }
    const long = "x".repeat(5_000);
    expect(ModelFindingSchema.parse(modelFinding({ title: long })).title).toBe(long);
    expect(ReviewResultSchema.parse(result()).findings[0].title).toBeNull();
    // Everything else is as strict as before.
    expect(ModelFindingSchema.safeParse(modelFinding({ issue: "" })).success).toBe(false);
  });

  it("turns model output into the stored form", () => {
    const stored = toFinding(ModelFindingSchema.parse(modelFinding({ title: " **Off by one.**\n" })));
    expect(stored).toEqual(finding({ title: "Off by one" }));
    expect(FindingSchema.parse(stored)).toEqual(stored);
    for (const title of [null, "", "  ", "**"]) {
      expect("title" in toFinding(modelFinding({ title }) as ModelFinding)).toBe(false);
    }
    expect(toFinding(modelFinding({ title: "word ".repeat(40) }) as ModelFinding).title?.length).toBeLessThanOrEqual(80);
  });

  it("asks both providers for the title, with its description and as a required key", () => {
    const tool = { name: "report_finding", description: "x", parameters: ModelFindingSchema };
    const requests = [
      z.toJSONSchema(ModelFindingSchema, { io: "input" }),
      zodResponsesFunction(tool).parameters,
      zodTextFormat(ReviewResultSchema, "review_result").schema,
      zodOutputFormat(ReviewResultSchema).schema,
    ];
    for (const request of requests) {
      const json = JSON.stringify(request);
      expect(json).toContain("The problem in at most 80 characters: one line, no trailing period.");
      expect(json).toMatch(/"required":\[[^\]]*"endLine","title","issue"/);
    }
    // OpenAI's strict mode refuses defaults.
    expect(JSON.stringify(requests.slice(1, 3))).not.toContain('"default"');
  });
});

describe("groupFindingsByCategory", () => {
  it("returns every category, preserving finding order", () => {
    const a = finding({ category: "security", issue: "a" });
    const b = finding({ category: "bug", issue: "b" });
    const c = finding({ category: "security", issue: "c" });

    const groups = groupFindingsByCategory([a, b, c]);

    expect(Object.keys(groups)).toEqual([...FINDING_CATEGORIES]);
    expect(groups.security).toEqual([a, c]);
    expect(groups.bug).toEqual([b]);
    expect(groups.performance).toEqual([]);
    expect(groups.best_practice).toEqual([]);
    expect(groups.refactoring).toEqual([]);
  });

  it("keeps the input element type (e.g. findings with ids)", () => {
    const withId: FindingWithId = { ...finding(), id: "f1" };
    const groups = groupFindingsByCategory([withId]);
    expect(groups.bug[0].id).toBe("f1");
    expectTypeOf(groups.bug).toEqualTypeOf<FindingWithId[]>();
  });

  it("does not share arrays between calls", () => {
    groupFindingsByCategory([finding()]);
    expect(groupFindingsByCategory([]).bug).toEqual([]);
  });
});
