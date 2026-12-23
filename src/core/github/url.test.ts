import { describe, expect, it } from "vitest";

import { InputError, toErrorInfo } from "../errors";
import {
  GitHubTargetSchema,
  MAX_PR_NUMBER,
  ReviewTargetSchema,
  type DemoTarget,
  type GitHubTarget,
} from "../source/types";
import {
  formatTargetLabel,
  GITHUB_URL_ERROR_MESSAGE,
  MAX_GITHUB_URL_LENGTH,
  parseGitHubUrl,
  RESERVED_GITHUB_PATH_SEGMENTS,
  targetUrl,
} from "./url";

const pr = (owner: string, repo: string, number: number): GitHubTarget => ({ kind: "github_pr", owner, repo, number });
const repo = (owner: string, name: string, ref: string | null = null): GitHubTarget => ({
  kind: "github_repo",
  owner,
  repo: name,
  ref,
});

function rejection(input: unknown): InputError {
  try {
    parseGitHubUrl(input);
  } catch (error) {
    expect(error).toBeInstanceOf(InputError);
    return error as InputError;
  }
  throw new Error(`expected ${JSON.stringify(input)} to be rejected`);
}

describe("parseGitHubUrl: accepted forms", () => {
  it.each<[string, GitHubTarget]>([
    ["https://github.com/octo/hello/pull/1", pr("octo", "hello", 1)],
    ["https://github.com/octo/hello/pull/1/files", pr("octo", "hello", 1)],
    ["https://github.com/octo/hello/pull/42/commits", pr("octo", "hello", 42)],
    ["https://github.com/octo/hello/pull/7/", pr("octo", "hello", 7)],
    [`https://github.com/octo/hello/pull/${MAX_PR_NUMBER}`, pr("octo", "hello", MAX_PR_NUMBER)],
    ["https://github.com/octo/hello", repo("octo", "hello")],
    ["https://github.com/octo/hello/", repo("octo", "hello")],
    ["https://github.com/octo/hello.git", repo("octo", "hello")],
    ["https://github.com/octo/hello.git/", repo("octo", "hello")],
    ["https://github.com/octo/hello/tree/main", repo("octo", "hello", "main")],
    [
      "https://github.com/lawry98/codereview-ai/tree/a9c2f7f811d69645b124b4553b378d1f93051f39",
      repo("lawry98", "codereview-ai", "a9c2f7f811d69645b124b4553b378d1f93051f39"),
    ],
    ["https://github.com/octo/hello/tree/feature%2Flogin", repo("octo", "hello", "feature/login")],
    ["github.com/octo/hello/pull/3", pr("octo", "hello", 3)],
    ["github.com/octo/hello", repo("octo", "hello")],
    ["www.github.com/octo/hello", repo("octo", "hello")],
    ["https://www.github.com/octo/hello/pull/9", pr("octo", "hello", 9)],
    ["http://github.com/octo/hello/pull/2", pr("octo", "hello", 2)],
    ["HTTPS://GitHub.com/Octo/Hello", repo("Octo", "Hello")],
    ["https://github.com/octo/hello/pull/5?diff=split#discussion_r1", pr("octo", "hello", 5)],
    ["https://github.com/octo/hello#readme", repo("octo", "hello")],
    ["octo/hello#5", pr("octo", "hello", 5)],
    ["octo/hello", repo("octo", "hello")],
    ["octo/hello.git", repo("octo", "hello")],
    ["  https://github.com/octo/hello/pull/1  \n", pr("octo", "hello", 1)],
    ["https://github.com/a-b-c/my.repo_name-2", repo("a-b-c", "my.repo_name-2")],
    ["https://github.com/octo/.github", repo("octo", ".github")],
  ])("%s", (input, expected) => {
    const target = parseGitHubUrl(input);
    expect(target).toEqual(expected);
    expect(ReviewTargetSchema.parse(target)).toEqual(expected);
    expect(GitHubTargetSchema.parse(target)).toEqual(expected);
  });
});

describe("parseGitHubUrl: rejected input", () => {
  it.each<[string, unknown]>([
    ["another host", "https://gitlab.com/octo/hello/pull/1"],
    ["a lookalike host", "https://github.com.evil.com/octo/hello"],
    ["a lookalike host (scheme-less)", "github.com.evil.com/octo/hello"],
    ["a subdomain", "https://gist.github.com/octo/hello"],
    ["credentials", "https://u:p@github.com/octo/hello"],
    ["a user name", "https://user@github.com/octo/hello"],
    ["a port", "https://github.com:443/octo/hello"],
    ["a port (scheme-less)", "github.com:8080/octo/hello"],
    ["no repository", "https://github.com/octo"],
    ["no path", "https://github.com"],
    ["PR number 0", "https://github.com/octo/hello/pull/0"],
    ["non-numeric PR number", "https://github.com/octo/hello/pull/abc"],
    ["negative PR number", "https://github.com/octo/hello/pull/-1"],
    ["leading-zero PR number", "https://github.com/octo/hello/pull/01"],
    ["PR number above the maximum", `https://github.com/octo/hello/pull/${MAX_PR_NUMBER + 1}`],
    ["shorthand PR number 0", "octo/hello#0"],
    ["shorthand non-numeric PR", "octo/hello#abc"],
    ["an issue URL", "https://github.com/octo/hello/issues/3"],
    ["a blob URL", "https://github.com/octo/hello/blob/main/README.md"],
    ["a multi-segment tree path", "https://github.com/octo/hello/tree/main/src"],
    ["an empty tree ref", "https://github.com/octo/hello/tree/"],
    ["an unknown PR tab", "https://github.com/octo/hello/pull/1/checks"],
    ["a repo named ..", "https://github.com/octo/.."],
    ["a repo named .", "https://github.com/octo/."],
    ["an owner named ..", "https://github.com/../hello"],
    ["dot segments in the path", "https://github.com/evil/../octo/hello"],
    ["a ref of ..", "https://github.com/octo/hello/tree/.."],
    ["an invalid ref", "https://github.com/octo/hello/tree/a..b"],
    ["bad percent-encoding in a ref", "https://github.com/octo/hello/tree/%E0%A4%A"],
    ["an empty path segment", "https://github.com/octo//hello"],
    ["a reserved first segment", "https://github.com/orgs/octo"],
    ["a reserved first segment (marketplace)", "https://github.com/marketplace/actions"],
    ["a reserved first segment (shorthand)", "settings/profile"],
    ["an invalid owner (leading hyphen)", "https://github.com/-octo/hello"],
    ["an owner over 39 characters", `https://github.com/${"a".repeat(40)}/hello`],
    ["a repo over 100 characters", `https://github.com/octo/${"r".repeat(101)}`],
    ["a repo of only .git", "https://github.com/octo/.git"],
    ["over 500 characters", `https://github.com/octo/hello?${"x".repeat(MAX_GITHUB_URL_LENGTH)}`],
    ["empty", ""],
    ["whitespace only", "   \t\n "],
    ["inner whitespace", "https://github.com/octo/hel lo"],
    ["a control character", "https://github.com/octo/hello\u0000"],
    ["a backslash", "https://github.com\\octo\\hello"],
    ["javascript:", "javascript:alert(document.cookie)"],
    ["a data: URL", "data:text/html,<script>alert(1)</script>"],
    ["an ftp URL", "ftp://github.com/octo/hello"],
    ["an ssh remote", "git@github.com:octo/hello.git"],
    ["a protocol-relative URL", "//github.com/octo/hello"],
    ["a single word", "hello"],
    ["three bare segments", "octo/hello/pull"],
    ["a non-string", 42],
    ["null", null],
    ["an object", { url: "https://github.com/octo/hello" }],
  ])("rejects %s", (_label, input) => {
    const error = rejection(input);
    expect(error.message).toBe(GITHUB_URL_ERROR_MESSAGE);
    expect(error.code).toBe("input_error");
    expect(error.issues).toHaveLength(1);
    expect(error.issues[0]).toMatch(/^url: /);
  });

  it("never echoes the rejected input in the message or issues", () => {
    const marker = "evil-marker-1234";
    for (const input of [
      `https://${marker}.com/octo/hello`,
      `https://github.com/${marker}/hello/issues/1`,
      `https://github.com/octo/hello/pull/${marker}`,
      `javascript:${marker}`,
      `${marker}.example/a/b`,
    ]) {
      const error = rejection(input);
      const info = JSON.stringify({ ...toErrorInfo(error), issues: error.issues });
      expect(info).not.toContain(marker);
    }
  });

  it("gives a specific reason for common mistakes", () => {
    expect(rejection("https://gitlab.com/o/r").issues[0]).toMatch(/github\.com/);
    expect(rejection("https://github.com:443/o/r").issues[0]).toMatch(/port/);
    expect(rejection("https://u:p@github.com/o/r").issues[0]).toMatch(/password/);
    expect(rejection("https://github.com/o/r/pull/0").issues[0]).toMatch(/pull request number/);
    expect(rejection("x".repeat(MAX_GITHUB_URL_LENGTH + 1)).issues[0]).toMatch(/too long/);
  });

  it("accepts input of exactly the maximum length", () => {
    const base = "https://github.com/octo/hello?";
    const input = base + "x".repeat(MAX_GITHUB_URL_LENGTH - base.length);
    expect(input).toHaveLength(MAX_GITHUB_URL_LENGTH);
    expect(parseGitHubUrl(input)).toEqual(repo("octo", "hello"));
  });

  it("rejects every reserved first segment, case-insensitively", () => {
    for (const segment of ["orgs", "settings", "marketplace", "apps", "features", "topics", "search"]) {
      expect(RESERVED_GITHUB_PATH_SEGMENTS.has(segment)).toBe(true);
    }
    for (const segment of ["notifications", "login", "sponsors"]) {
      expect(RESERVED_GITHUB_PATH_SEGMENTS.has(segment)).toBe(true);
      rejection(`https://github.com/${segment.toUpperCase()}/x`);
    }
  });
});

describe("formatTargetLabel and targetUrl", () => {
  it.each<[GitHubTarget, string, string]>([
    [pr("o", "r", 12), "o/r#12", "https://github.com/o/r/pull/12"],
    [repo("o", "r"), "o/r", "https://github.com/o/r"],
    [repo("o", "r", "main"), "o/r@main", "https://github.com/o/r/tree/main"],
    [repo("o", "r", "feature/login"), "o/r@feature/login", "https://github.com/o/r/tree/feature/login"],
    [repo("o", "r", "fix#1"), "o/r@fix#1", "https://github.com/o/r/tree/fix%231"],
  ])("%j", (target, label, url) => {
    expect(formatTargetLabel(target)).toBe(label);
    expect(targetUrl(target)).toBe(url);
  });

  it("round-trips targetUrl through parseGitHubUrl", () => {
    for (const target of [pr("octo", "hello", 99), repo("octo", "hello"), repo("octo", "hello", "v1.2.3")]) {
      expect(parseGitHubUrl(targetUrl(target))).toEqual(target);
    }
  });

  it("labels a demo target demo/<slug>", () => {
    const demo: DemoTarget = { kind: "demo", slug: "ts-sql-injection" };
    expect(formatTargetLabel(demo)).toBe("demo/ts-sql-injection");
  });
});
