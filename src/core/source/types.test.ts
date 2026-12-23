import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  CHANGED_FILE_STATUSES,
  DEMO_SLUG_PATTERN,
  DemoTargetSchema,
  GitHubTargetSchema,
  isValidGitHubRepoName,
  isValidGitRef,
  MAX_DEMO_SLUG_LENGTH,
  MAX_PR_NUMBER,
  ReviewTargetSchema,
  SOURCE_KINDS,
  type ChangedFile,
  type CodeSource,
  type DemoTarget,
  type GitHubTarget,
  type ReviewTarget,
  type SourceInfo,
} from "./types";

describe("ReviewTargetSchema", () => {
  it.each<[string, ReviewTarget]>([
    ["a PR", { kind: "github_pr", owner: "lawry98", repo: "codereview-ai", number: 1 }],
    ["the largest PR number", { kind: "github_pr", owner: "o", repo: "r", number: MAX_PR_NUMBER }],
    ["a repo on its default branch", { kind: "github_repo", owner: "vercel", repo: "next.js", ref: null }],
    ["a repo at a branch", { kind: "github_repo", owner: "o", repo: "r", ref: "main" }],
    ["a repo at a nested branch", { kind: "github_repo", owner: "o", repo: "r", ref: "feature/new-ui" }],
    [
      "a repo at a sha",
      { kind: "github_repo", owner: "lawry98", repo: "codereview-ai", ref: "a9c2f7f811d69645b124b4553b378d1f93051f39" },
    ],
    ["a repo at a tag", { kind: "github_repo", owner: "o", repo: "r", ref: "v1.2.3" }],
    ["a 39-character owner", { kind: "github_repo", owner: `a${"b".repeat(38)}`, repo: "r", ref: null }],
    ["a repo name with dots, dashes and underscores", { kind: "github_repo", owner: "o-1", repo: "a.b_c-d", ref: null }],
    ["a repo name starting with a dot", { kind: "github_repo", owner: "o", repo: ".github", ref: null }],
    ["a demo example", { kind: "demo", slug: "ts-sql-injection" }],
  ])("accepts %s", (_name, target) => {
    expect(ReviewTargetSchema.parse(target)).toEqual(target);
  });

  it("strips unknown keys", () => {
    const parsed = ReviewTargetSchema.parse({ kind: "github_pr", owner: "o", repo: "r", number: 2, extra: "x" });
    expect(parsed).toEqual({ kind: "github_pr", owner: "o", repo: "r", number: 2 });
  });

  it.each<[string, unknown]>([
    ["an unknown kind", { kind: "gitlab_mr", owner: "o", repo: "r", number: 1 }],
    ["a missing kind", { owner: "o", repo: "r", number: 1 }],
    ["not an object", "https://github.com/o/r/pull/1"],
    ["null", null],
    ["PR number 0", { kind: "github_pr", owner: "o", repo: "r", number: 0 }],
    ["a negative PR number", { kind: "github_pr", owner: "o", repo: "r", number: -1 }],
    ["a fractional PR number", { kind: "github_pr", owner: "o", repo: "r", number: 1.5 }],
    ["a PR number above 2^31-1", { kind: "github_pr", owner: "o", repo: "r", number: MAX_PR_NUMBER + 1 }],
    ["a PR number as a string", { kind: "github_pr", owner: "o", repo: "r", number: "1" }],
    ["a PR without a number", { kind: "github_pr", owner: "o", repo: "r" }],
    ["a repo without ref", { kind: "github_repo", owner: "o", repo: "r" }],
    ["an owner starting with a hyphen", { kind: "github_repo", owner: "-o", repo: "r", ref: null }],
    ["an owner over 39 characters", { kind: "github_repo", owner: "a".repeat(40), repo: "r", ref: null }],
    ["an owner with a dot", { kind: "github_repo", owner: "o.x", repo: "r", ref: null }],
    ["an owner with a slash", { kind: "github_repo", owner: "o/x", repo: "r", ref: null }],
    ["an empty owner", { kind: "github_repo", owner: "", repo: "r", ref: null }],
    ["repo '.'", { kind: "github_repo", owner: "o", repo: ".", ref: null }],
    ["repo '..'", { kind: "github_repo", owner: "o", repo: "..", ref: null }],
    ["a repo with a slash", { kind: "github_repo", owner: "o", repo: "r/x", ref: null }],
    ["a repo over 100 characters", { kind: "github_repo", owner: "o", repo: "r".repeat(101), ref: null }],
    ["an empty repo", { kind: "github_repo", owner: "o", repo: "", ref: null }],
    ["an empty ref", { kind: "github_repo", owner: "o", repo: "r", ref: "" }],
    ["a ref with '..'", { kind: "github_repo", owner: "o", repo: "r", ref: "a..b" }],
    ["a ref with a space", { kind: "github_repo", owner: "o", repo: "r", ref: "my branch" }],
    ["a demo without a slug", { kind: "demo" }],
    ["a demo with an invalid slug", { kind: "demo", slug: "../x" }],
    // `local` is a source kind only, never a target (P5-plan-01): no surface input may name a filesystem path.
    ["a local target with a root", { kind: "local", root: "/" }],
    ["a local target with a path", { kind: "local", path: "." }],
    ["a bare local target", { kind: "local" }],
  ])("rejects %s", (_name, value) => {
    expect(ReviewTargetSchema.safeParse(value).success).toBe(false);
  });
});

describe("DemoTargetSchema", () => {
  it.each(["a", "ts-sql-injection", "go-path-traversal", "abc123", "1-2-3", "x".repeat(MAX_DEMO_SLUG_LENGTH)])(
    "accepts slug %j",
    (slug) => {
      const target: DemoTarget = { kind: "demo", slug };
      expect(DemoTargetSchema.parse(target)).toEqual(target);
      expect(DEMO_SLUG_PATTERN.test(slug)).toBe(true);
    },
  );

  it.each<[string, unknown]>([
    ["uppercase letters", "TS-sql"],
    ["a double hyphen", "ts--sql"],
    ["a leading hyphen", "-ts"],
    ["a trailing hyphen", "ts-"],
    [`${MAX_DEMO_SLUG_LENGTH + 1} characters`, "x".repeat(MAX_DEMO_SLUG_LENGTH + 1)],
    ["a path traversal", "../x"],
    ["a slash", "a/b"],
    ["an underscore", "a_b"],
    ["a dot", "a.b"],
    ["a space", "a b"],
    ["a trailing newline", "abc\n"],
    ["an empty string", ""],
    ["a number", 12],
  ])("rejects a slug with %s", (_name, slug) => {
    expect(DemoTargetSchema.safeParse({ kind: "demo", slug }).success).toBe(false);
    expect(ReviewTargetSchema.safeParse({ kind: "demo", slug }).success).toBe(false);
  });

  it("strips unknown keys", () => {
    expect(DemoTargetSchema.parse({ kind: "demo", slug: "a-b", answerKey: "x" })).toEqual({ kind: "demo", slug: "a-b" });
  });
});

describe("GitHubTargetSchema", () => {
  it("accepts PR and repository targets", () => {
    const targets: GitHubTarget[] = [
      { kind: "github_pr", owner: "o", repo: "r", number: 1 },
      { kind: "github_repo", owner: "o", repo: "r", ref: null },
    ];
    for (const target of targets) expect(GitHubTargetSchema.parse(target)).toEqual(target);
  });

  it("rejects demo targets and invalid GitHub targets", () => {
    expect(GitHubTargetSchema.safeParse({ kind: "demo", slug: "a" }).success).toBe(false);
    expect(GitHubTargetSchema.safeParse({ kind: "github_pr", owner: "o", repo: "..", number: 1 }).success).toBe(false);
  });
});

describe("isValidGitHubRepoName", () => {
  it("accepts GitHub's charset and rejects '.' and '..'", () => {
    expect(isValidGitHubRepoName("codereview-ai")).toBe(true);
    expect(isValidGitHubRepoName("...")).toBe(true);
    expect(isValidGitHubRepoName(".")).toBe(false);
    expect(isValidGitHubRepoName("..")).toBe(false);
    expect(isValidGitHubRepoName("a b")).toBe(false);
  });
});

describe("isValidGitRef", () => {
  it.each(["main", "feature/x", "release-1.0", "v1.2.3", "a9c2f7f", "user+fix", "issue#12", "HEAD"])(
    "accepts %j",
    (ref) => {
      expect(isValidGitRef(ref)).toBe(true);
    },
  );

  it.each([
    "",
    "a".repeat(256),
    "a..b",
    "a b",
    "a\tb",
    "a\u0000b",
    "a~1",
    "a^",
    "a:b",
    "a?",
    "a*",
    "a[b",
    "a\\b",
    "a@{1}",
    "a//b",
    "-flag",
    "/main",
    "main/",
    "main.",
    "main.lock",
    ".hidden",
    "feature/.hidden",
    "@",
  ])("rejects %j", (ref) => {
    expect(isValidGitRef(ref)).toBe(false);
  });
});

describe("source contract constants", () => {
  it("lists the source kinds and changed-file statuses", () => {
    expect(SOURCE_KINDS).toEqual(["github_pr", "github_repo", "memory", "demo", "local"]);
    expect(CHANGED_FILE_STATUSES).toEqual(["added", "modified", "removed", "renamed", "other"]);
  });

  it("keeps local a source kind only, never a review target kind", () => {
    const targetKinds = ReviewTargetSchema.options.map((option) => option.shape.kind.value);
    expect(targetKinds).toEqual(["github_pr", "github_repo", "demo"]);
    expect(SOURCE_KINDS).toContain("local");
    expect(targetKinds).not.toContain("local");
  });

  it("types a minimal CodeSource implementation", async () => {
    const info: SourceInfo = {
      kind: "memory",
      label: "example",
      title: null,
      description: null,
      ref: "memory",
      baseRef: null,
      url: null,
    };
    const changed: ChangedFile[] = [
      { path: "a.ts", previousPath: null, status: "modified", additions: 1, deletions: 0, patch: "@@ -1 +1 @@" },
    ];
    const source: CodeSource = {
      kind: "memory",
      info: async () => info,
      changedFiles: async () => changed,
      listFiles: async () => [{ path: "a.ts", size: 3 }],
      readFile: async (path) => ({ path, content: "abc", size: 3 }),
    };
    expect(await source.info()).toEqual(info);
    expect(await source.changedFiles({ signal: new AbortController().signal })).toEqual(changed);
    expect(await source.readFile("a.ts")).toEqual({ path: "a.ts", content: "abc", size: 3 });
  });

  it("stays SDK-free so client components can import it", () => {
    const text = readFileSync(fileURLToPath(new URL("./types.ts", import.meta.url)), "utf8");
    const specifiers = [...text.matchAll(/^import\s[^;]*?from\s+"([^"]+)"/gm)].map((match) => match[1]);
    expect(specifiers).toEqual(["zod"]);
  });
});
