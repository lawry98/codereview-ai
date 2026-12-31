import { beforeAll, describe, expect, it } from "vitest";

import { InputError } from "../errors";
import type { FindingWithId } from "../review/schema";
import type { ChangedFile, GitHubPrTarget } from "../source/types";
import prJson from "./__fixtures__/pr-1.json";
import { createGitHubClient } from "./client";
import { createFixtureFetch, type GitHubFixture } from "./fixtures";
import {
  buildPullRequestReview,
  commentableLines,
  escapeInline,
  FOLDED_HEADING,
  foldCommentsIntoBody,
  hasReviewMarker,
  INVALID_COMMIT_ID_MESSAGE,
  MAX_INLINE_COMMENTS,
  MAX_REVIEW_BODY_CHARS,
  OUTSIDE_DIFF_HEADING,
  OVERFLOW_HEADING,
  REVIEW_TITLE,
  type ReviewCommentInput,
  reviewMarker,
  sanitizeMarkdown,
  SIMULATED_COMMENT_PREFIX,
  SIMULATED_REVIEW_BANNER,
  TRUNCATED_NOTE,
} from "./review-comments";
import { createGitHubSource, PATCH_TRUNCATED_MARKER } from "./source";

const HEAD_SHA = "a9c2f7f811d69645b124b4553b378d1f93051f39";
const OTHER_SHA = "0123456789abcdef0123456789abcdef01234567";
const PR_TARGET: GitHubPrTarget = { kind: "github_pr", owner: "lawry98", repo: "codereview-ai", number: 1 };
const ZWSP = "\u200b";

/** The real changed files of lawry98/codereview-ai#1, read through the GitHub source from the recorded fixture. */
let prFiles: ChangedFile[];

beforeAll(async () => {
  const client = createGitHubClient({ fetch: createFixtureFetch(prJson as GitHubFixture) });
  const files = await createGitHubSource(PR_TARGET, { client, maxFileBytes: 200_000 }).changedFiles();
  if (files === null) throw new Error("the PR fixture has no changed files");
  prFiles = files;
});

/** Two hunks: new-side lines 1-4 and 11-12. */
const MULTI_HUNK_PATCH = [
  "@@ -1,3 +1,4 @@ function first() {",
  " a",
  "-b",
  "+B",
  "+C",
  " d",
  "@@ -10,2 +11,2 @@",
  " x",
  "-y",
  "\\ No newline at end of file",
  "+y",
  "\\ No newline at end of file",
].join("\n");

const REMOVED_FILE: ChangedFile = {
  path: "src/old.ts",
  previousPath: null,
  status: "removed",
  additions: 0,
  deletions: 2,
  patch: "@@ -1,2 +0,0 @@\n-one\n-two",
};

const MULTI_HUNK_FILE: ChangedFile = {
  path: "src/multi.ts",
  previousPath: null,
  status: "modified",
  additions: 3,
  deletions: 2,
  patch: MULTI_HUNK_PATCH,
};

function changedFiles(): ChangedFile[] {
  return [...prFiles, REMOVED_FILE, MULTI_HUNK_FILE];
}

let nextId = 0;

function finding(overrides: Partial<FindingWithId> = {}): FindingWithId {
  nextId += 1;
  return {
    id: `f${nextId}`,
    category: "bug",
    severity: "warning",
    file: "README.md",
    line: 25,
    endLine: null,
    issue: `Issue ${nextId}.`,
    suggestion: `Suggestion ${nextId}.`,
    fixedCode: null,
    ...overrides,
  };
}

function input(findings: FindingWithId[], overrides: Partial<ReviewCommentInput> = {}): ReviewCommentInput {
  return {
    summary: "Looks mostly fine.",
    overallScore: 7,
    findings,
    simulated: false,
    provider: "anthropic",
    model: "claude-opus-5-5",
    mode: "single-agent",
    droppedCount: 0,
    ...overrides,
  };
}

function build(findings: FindingWithId[], overrides: Partial<ReviewCommentInput> = {}) {
  return buildPullRequestReview(input(findings, overrides), { changedFiles: changedFiles(), commitId: HEAD_SHA });
}

function lines(set: Set<number>): number[] {
  return [...set].sort((a, b) => a - b);
}

describe("commentableLines", () => {
  it("returns the new-side added and context lines of every hunk", () => {
    const hunks = commentableLines(MULTI_HUNK_PATCH);
    expect(hunks.map(({ start, end }) => ({ start, end }))).toEqual([
      { start: 1, end: 4 },
      { start: 11, end: 12 },
    ]);
    expect(hunks.map((hunk) => lines(hunk.lines))).toEqual([
      [1, 2, 3, 4],
      [11, 12],
    ]);
  });

  it("defaults omitted header counts to 1", () => {
    const hunks = commentableLines("@@ -1 +1 @@\n-old\n+new");
    expect(hunks).toHaveLength(1);
    expect(hunks[0]).toMatchObject({ start: 1, end: 1 });
    expect(lines(hunks[0].lines)).toEqual([1]);
  });

  it("gives a deletion-only hunk no commentable lines", () => {
    const hunks = commentableLines("@@ -3,2 +2,0 @@\n-a\n-b");
    expect(hunks).toHaveLength(1);
    expect(hunks[0]).toMatchObject({ start: 2, end: 1 });
    expect(hunks[0].lines.size).toBe(0);
  });

  it("ignores a trailing newline, CRLF line ends and text after the header", () => {
    const hunks = commentableLines("@@ -5,2 +5,3 @@ class A {\r\n ctx\r\n+added\r\n ctx2\r\n");
    expect(lines(hunks[0].lines)).toEqual([5, 6, 7]);
  });

  it("stops a hunk at the truncation marker of a cut patch", () => {
    const patch = `@@ -1,5 +1,6 @@\n a\n+b\n c\n${PATCH_TRUNCATED_MARKER}`;
    const hunks = commentableLines(patch);
    expect(hunks[0]).toMatchObject({ start: 1, end: 6 });
    expect(lines(hunks[0].lines)).toEqual([1, 2, 3]);
  });

  it("stops a hunk at a garbled line or once its counts are used up", () => {
    expect(lines(commentableLines("@@ -1,3 +1,3 @@\n a\nnot a diff line\n b\n c")[0].lines)).toEqual([1]);
    expect(lines(commentableLines("@@ -1,1 +1,1 @@\n a\n b\n+c")[0].lines)).toEqual([1]);
  });

  it("returns [] for null, empty and garbled patches", () => {
    expect(commentableLines(null)).toEqual([]);
    expect(commentableLines("")).toEqual([]);
    expect(commentableLines("not a patch at all\n+x")).toEqual([]);
    expect(commentableLines("@@ garbage @@\n+x\n y")).toEqual([]);
    expect(commentableLines("@@ -1,1 +0,1 @@\n+x")).toEqual([]);
    expect(commentableLines("@@ -1,1 +99999999999999999999,1 @@\n+x")).toEqual([]);
  });

  it("reads the hunks of the recorded PR fixture", () => {
    const byPath = new Map(prFiles.map((file) => [file.path, commentableLines(file.patch)]));
    expect(byPath.get("README.md")?.map((hunk) => lines(hunk.lines))).toEqual([[22, 23, 24, 25, 26, 27, 28]]);
    expect(byPath.get("src/app/api/analyze/route.ts")?.map((hunk) => [hunk.start, hunk.end])).toEqual([[119, 127]]);
    expect(lines(byPath.get("src/lib/anthropic.ts")?.[0].lines ?? new Set())).toEqual([
      6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
    ]);
  });
});

describe("sanitizeMarkdown", () => {
  it("breaks mentions, escapes HTML, fences, images and issue references", () => {
    expect(sanitizeMarkdown("ping @octocat and @org/team")).toBe(`ping @${ZWSP}octocat and @${ZWSP}org/team`);
    expect(sanitizeMarkdown("<img src=x onerror=alert(1)>")).toBe("&lt;img src=x onerror=alert(1)>");
    expect(sanitizeMarkdown("```js\ncode\n~~~")).toBe(`\`${ZWSP}\`\`js\ncode\n~${ZWSP}~~`);
    expect(sanitizeMarkdown("![x](https://example.invalid/p.png)")).toBe(`!${ZWSP}[x](https://example.invalid/p.png)`);
    expect(sanitizeMarkdown("see #12")).toBe(`see #${ZWSP}12`);
  });

  it("keeps ordinary text, normalises line breaks and replaces control and bidi characters", () => {
    expect(sanitizeMarkdown("Use `a && b` here; ~~old~~ is fine.")).toBe("Use `a && b` here; ~~old~~ is fine.");
    expect(sanitizeMarkdown("a\r\nb\rc\u0007d\u202ee")).toBe("a\nb\nc\ufffdd\ufffde");
    expect(sanitizeMarkdown(sanitizeMarkdown("@octocat"))).toBe(`@${ZWSP}octocat`);
  });
});

describe("sanitizeMarkdown: character references", () => {
  it.each([
    ["&commat;octocat", "&amp;commat;octocat"],
    ["&#x40;octocat", "&amp;#x40;octocat"],
    ["&#X40;octocat", "&amp;#X40;octocat"],
    ["&#64;octocat", `&amp;#${ZWSP}64;octocat`],
    ["&lt;img src=x&gt;", "&amp;lt;img src=x&amp;gt;"],
    ["&amp;commat;octocat", "&amp;amp;commat;octocat"],
    ["&CounterClockwiseContourIntegral;", "&amp;CounterClockwiseContourIntegral;"],
    ["&<b>", "&&lt;b>"],
  ])("writes %s so that it reads as written", (text, expected) => {
    expect(sanitizeMarkdown(text)).toBe(expected);
  });

  it("leaves other ampersands alone", () => {
    for (const text of ["a && b", "Q&A", "?a=1&b=2", "R&D; done", "&", "& amp;"]) {
      expect(sanitizeMarkdown(text)).toBe(text === "R&D; done" ? "R&amp;D; done" : text);
    }
  });
});

describe("escapeInline", () => {
  it.each([
    ["Token signatures are never checked", "Token signatures are never checked"],
    ["SELECT * reads every column", "SELECT \\* reads every column"],
    ["`user_id` is a**b", "\\`user\\_id\\` is a\\*\\*b"],
    ["ends with a backslash \\", "ends with a backslash \\\\"],
    ["\\** out", "\\\\\\*\\* out"],
    ["[click](https://evil.example)", "\\[click\\](https://evil.example)"],
    ["~~gone~~ | cell", "\\~\\~gone\\~\\~ \\| cell"],
    ["one\n\n# two\r\nthree", "one # two three"],
  ])("escapes %j", (text, expected) => {
    expect(escapeInline(text)).toBe(expected);
  });

  it("neutralises what sanitizeMarkdown does", () => {
    expect(escapeInline("@octocat &commat;octocat <img src=x> #12 ![x](y) <!-- m -->")).toBe(
      `@${ZWSP}octocat &amp;commat;octocat &lt;img src=x> #${ZWSP}12 !${ZWSP}\\[x\\](y) &lt;!-- m -->`,
    );
  });
});

describe("reviewMarker and hasReviewMarker", () => {
  it("formats the marker and rejects a non-sha commit id", () => {
    expect(reviewMarker(HEAD_SHA)).toBe(`<!-- codereview-ai:review commit=${HEAD_SHA} -->`);
    expect(() => reviewMarker("main")).toThrow(InputError);
    expect(() => reviewMarker(`${HEAD_SHA} --><img src=x>`)).toThrow(INVALID_COMMIT_ID_MESSAGE);
  });

  it("only accepts the marker of the same sha as the last line", () => {
    const body = `Review\n\n${reviewMarker(HEAD_SHA)}`;
    expect(hasReviewMarker(body, HEAD_SHA)).toBe(true);
    expect(hasReviewMarker(`${body}\r\n\n`, HEAD_SHA)).toBe(true);
    expect(hasReviewMarker(body, OTHER_SHA)).toBe(false);
    expect(hasReviewMarker(`${body}\n\nmore text`, HEAD_SHA)).toBe(false);
    expect(hasReviewMarker(null, HEAD_SHA)).toBe(false);
    expect(hasReviewMarker(undefined, HEAD_SHA)).toBe(false);
    expect(hasReviewMarker(body, "not-a-sha")).toBe(false);
  });
});

describe("buildPullRequestReview", () => {
  it("puts findings on diff lines inline and the rest in the body", () => {
    const added = finding({ file: "README.md", line: 25 });
    const unchangedFile = finding({ file: "package.json", line: 5 });
    const outsideHunk = finding({ file: "src/lib/anthropic.ts", line: 40 });
    const range = finding({ file: "src/app/api/analyze/route.ts", line: 122, endLine: 124 });
    const acrossHunks = finding({ file: "src/multi.ts", line: 3, endLine: 12 });
    const pastHunkEnd = finding({ file: "src/lib/anthropic.ts", line: 15, endLine: 30 });
    const removed = finding({ file: "src/old.ts", line: 1 });
    const noFile = finding({ file: null, line: null });
    const noLine = finding({ file: "README.md", line: null });

    const built = build([added, unchangedFile, outsideHunk, range, acrossHunks, pastHunkEnd, removed, noFile, noLine]);
    const { payload } = built;

    expect(payload.commit_id).toBe(HEAD_SHA);
    expect(payload.event).toBe("COMMENT");
    const placements = payload.comments.map(({ path, line, side, start_line, start_side }) =>
      start_line === undefined ? { path, line, side } : { path, line, side, start_line, start_side },
    );
    expect(placements).toEqual([
      { path: "README.md", line: 25, side: "RIGHT" },
      { path: "src/app/api/analyze/route.ts", line: 124, side: "RIGHT", start_line: 122, start_side: "RIGHT" },
      { path: "src/multi.ts", line: 3, side: "RIGHT" },
      { path: "src/lib/anthropic.ts", line: 15, side: "RIGHT" },
    ]);
    expect(payload.comments[0].body).toContain(added.issue);
    expect(built.inlineCount).toBe(4);
    expect(built.bodyCount).toBe(5);

    const [beforeOutside, outsideSection] = payload.body.split(OUTSIDE_DIFF_HEADING);
    expect(beforeOutside).toContain("**Findings:** 4 inline, 5 in this review body");
    for (const [entry, location] of [
      [unchangedFile, "package.json:5"],
      [outsideHunk, "src/lib/anthropic.ts:40"],
      [removed, "src/old.ts:1"],
      [noFile, "(no file)"],
      [noLine, "README.md"],
    ] as const) {
      expect(outsideSection).toContain(`#### \`${location}\``);
      expect(outsideSection).toContain(entry.issue);
    }
    for (const entry of [added, range, acrossHunks, pastHunkEnd]) expect(payload.body).not.toContain(entry.issue);
  });

  it("lists everything in the body when there is no diff", () => {
    const built = buildPullRequestReview(input([finding()]), { changedFiles: null, commitId: HEAD_SHA });
    expect(built.payload.comments).toEqual([]);
    expect(built.bodyCount).toBe(1);
    expect(built.payload.body).toContain("#### `README.md:25`");
  });

  it("lays out the body: title, summary, score, counts, footer, marker last", () => {
    const { payload } = build([finding(), finding({ file: "package.json" })], { droppedCount: 2, mode: "multi-agent" });
    const body = payload.body;
    expect(body.startsWith(`${REVIEW_TITLE}\n\nLooks mostly fine.\n\n**Score:** 7/10\n\n`)).toBe(true);
    expect(body).toContain("**Findings:** 1 inline, 1 in this review body, 2 dropped by the verifier");
    expect(body).toContain("\n\n---\n\nProvider: anthropic | Model: claude-opus-5-5 | Mode: multi-agent\n\n");
    expect(body.endsWith(`\n${reviewMarker(HEAD_SHA)}`)).toBe(true);
    expect(hasReviewMarker(body, HEAD_SHA)).toBe(true);
    expect(hasReviewMarker(body, OTHER_SHA)).toBe(false);
    expect(build([finding()]).payload.body).not.toContain("dropped");
  });

  it("handles a report without summary, score, provider or findings", () => {
    const { payload } = build([], { summary: null, overallScore: null, provider: null, model: null });
    expect(payload.body).toContain("No summary was produced.");
    expect(payload.body).toContain("No findings.");
    expect(payload.body).not.toContain("**Score:**");
    expect(payload.body).toContain("Provider: unknown | Model: unknown | Mode: single-agent");
  });

  it("renders a comment with label, issue, suggestion and the fixed code in a plain fence", () => {
    const { payload } = build([
      finding({
        severity: "critical",
        category: "security",
        issue: "SQL built from input.",
        suggestion: "Use a parameterised query.",
        fixedCode: "db.query(sql, [id]);\n",
      }),
    ]);
    expect(payload.comments[0].body).toBe(
      "**Critical - security**\n\nSQL built from input.\n\n**Suggestion:** Use a parameterised query.\n\n" +
        "```\ndb.query(sql, [id]);\n```",
    );
    expect(payload.comments[0].body).not.toContain("suggestion\n");
  });

  it("puts the title in the label, inline and in the body", () => {
    const titled = {
      severity: "critical",
      category: "security",
      title: "SQL is built from user_input",
      issue: "The id goes into the query as text.",
      suggestion: "Use a parameterised query.",
    } as const;
    const comment =
      "**Critical - security: SQL is built from user\\_input**\n\nThe id goes into the query as text.\n\n" +
      "**Suggestion:** Use a parameterised query.";
    const { payload } = build([finding(titled), finding({ ...titled, file: "package.json", line: 5 })]);
    expect(payload.comments.map((entry) => entry.body)).toEqual([comment]);
    expect(payload.body).toContain(`#### \`package.json:5\`\n\n${comment}\n\n---`);

    const simulated = build([finding(titled)], { simulated: true }).payload;
    expect(simulated.comments[0].body).toBe(`${SIMULATED_COMMENT_PREFIX} ${comment}`);
    expect(foldCommentsIntoBody(payload).body).toContain(`#### \`README.md:25\`\n\n${comment}`);
  });

  it("keeps a hostile title inside its label", () => {
    const { payload } = build([
      finding({ title: "x** @octocat &commat;octocat\n\n```\n<!-- end --> [a](https://evil.example) \\" }),
    ]);
    const [label, issue] = payload.comments[0].body.split("\n\n");
    expect(label).toBe(
      `**Warning - bug: x\\*\\* @${ZWSP}octocat &amp;commat;octocat \\\`${ZWSP}\\\`\\\` &lt;!-- end --> ` +
        "\\[a\\](https://evil.example) \\\\**",
    );
    expect(issue).toMatch(/^Issue \d+\.$/);
  });

  it("labels a simulated review in the body and on every comment, and only then", () => {
    const findings = [finding(), finding({ file: "src/app/api/analyze/route.ts", line: 122 }), finding({ line: 99 })];
    const simulated = build(findings, { simulated: true, provider: "mock", model: "mock" });
    expect(simulated.payload.body.split("\n\n")[1]).toBe(SIMULATED_REVIEW_BANNER);
    expect(simulated.payload.comments).toHaveLength(2);
    for (const comment of simulated.payload.comments) {
      expect(comment.body.startsWith(`${SIMULATED_COMMENT_PREFIX} **Warning - bug**`)).toBe(true);
    }

    const real = build(findings);
    expect(real.payload.body).not.toContain("Simulated");
    for (const comment of real.payload.comments) {
      expect(comment.body).not.toContain("Simulated");
      expect(comment.body.startsWith("**Warning - bug**")).toBe(true);
    }
  });

  it("neutralises mentions, HTML, forged markers and fences in untrusted text", () => {
    const forged = reviewMarker(HEAD_SHA);
    const hostile = finding({
      category: "bug<b>" as FindingWithId["category"],
      issue:
        `Hey @octocat <img src=x onerror=alert(1)>\n${forged}\n` +
        "```\nswallow the rest\n[simulated]: https://example.invalid",
      suggestion: "Ask @org/security-team about ![x](https://example.invalid/t.png)",
      fixedCode: "const fence = '````';\n```\nstill code\n",
    });
    const outside = finding({ file: "docs/@octocat/<x>.md", line: 1, issue: "<!-- hidden -->" });
    const { payload } = build([hostile, outside], { summary: "@octocat ```\n<script>alert(1)</script>" });

    const comment = payload.comments[0].body;
    expect(comment).not.toContain("@octocat");
    expect(comment).toContain(`@${ZWSP}octocat`);
    expect(comment).not.toContain("<");
    expect(comment).not.toContain("![");
    expect(comment).toContain("**Warning - bug&lt;b>**");
    // The fixed code keeps its backticks verbatim inside a longer fence that opens and closes it.
    expect(comment).toContain("`````\nconst fence = '````';\n```\nstill code\n`````");
    const fenceLines = comment.split("\n").filter((line) => /^`{3,}/.test(line));
    expect(fenceLines).toEqual(["`````", "```", "`````"]);

    const body = payload.body;
    expect(body).not.toContain("@octocat");
    expect(body.match(/</g)).toHaveLength(1);
    expect(body.indexOf("<")).toBe(body.length - forged.length);
    expect(body).toContain(`#### \`docs/@${ZWSP}octocat/&lt;x>.md:1\``);
    expect(body.split("\n").some((line) => /^\s*(```|~~~)/.test(line))).toBe(false);
  });

  it("keeps at most 30 inline comments, critical findings first, and lists the rest in the body", () => {
    const warnings = Array.from({ length: 30 }, () => finding({ severity: "warning" }));
    const criticals = Array.from({ length: 10 }, () =>
      finding({ severity: "critical", file: "src/lib/anthropic.ts", line: 9 }),
    );
    const built = build([...warnings, ...criticals]);
    expect(built.inlineCount).toBe(MAX_INLINE_COMMENTS);
    expect(built.payload.comments).toHaveLength(30);
    expect(built.bodyCount).toBe(10);
    expect(built.payload.comments.slice(0, 10).every((comment) => comment.path === "src/lib/anthropic.ts")).toBe(true);

    const overflowSection = built.payload.body.split(OVERFLOW_HEADING)[1];
    expect(overflowSection).toBeDefined();
    for (const entry of warnings.slice(20)) expect(overflowSection).toContain(entry.issue);
    expect(built.payload.body).not.toContain(OUTSIDE_DIFF_HEADING);
    expect(built.payload.body).toContain("**Findings:** 30 inline, 10 in this review body");
  });

  it("caps a long body with the note and keeps the banner, footer and marker", () => {
    const { payload } = build([finding()], { summary: "word ".repeat(30_000), simulated: true, provider: "mock" });
    expect(payload.body.length).toBeLessThanOrEqual(MAX_REVIEW_BODY_CHARS);
    expect(payload.body).toContain(SIMULATED_REVIEW_BANNER);
    expect(payload.body).toContain(`\n\n${TRUNCATED_NOTE}\n\n---\n\nProvider: mock | `);
    expect(hasReviewMarker(payload.body, HEAD_SHA)).toBe(true);
  });

  it("caps a long comment and closes a fence cut in the middle", () => {
    const longIssue = build([finding({ issue: "x".repeat(70_000) })]).payload.comments[0].body;
    expect(longIssue.length).toBeLessThanOrEqual(MAX_REVIEW_BODY_CHARS);
    expect(longIssue.endsWith(`\n\n${TRUNCATED_NOTE}`)).toBe(true);

    const longCode = build([finding({ fixedCode: "line();\n".repeat(10_000) })]).payload.comments[0].body;
    expect(longCode.length).toBeLessThanOrEqual(MAX_REVIEW_BODY_CHARS);
    expect(longCode.endsWith(`\n\`\`\`\n\n${TRUNCATED_NOTE}`)).toBe(true);
    expect(longCode.split("\n").filter((line) => line === "```")).toHaveLength(2);
  });

  it("does not split a surrogate pair when cutting", () => {
    const { payload } = build([finding({ issue: "\u{1f600}".repeat(40_000) })]);
    const body = payload.comments[0].body;
    expect(body.length).toBeLessThanOrEqual(MAX_REVIEW_BODY_CHARS);
    expect(body).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
  });

  it("rejects a commit id that is not a full sha", () => {
    expect(() => buildPullRequestReview(input([]), { changedFiles: [], commitId: "main" })).toThrow(InputError);
  });

  it("is deterministic and does not modify its input", () => {
    const findings = [finding({ severity: "info" }), finding({ severity: "critical", file: "package.json" })];
    const files = changedFiles();
    const snapshot = JSON.stringify({ findings, files: files.map((file) => file.patch) });
    const first = buildPullRequestReview(input(findings), { changedFiles: files, commitId: HEAD_SHA });
    const second = buildPullRequestReview(input(findings), { changedFiles: files, commitId: HEAD_SHA });
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(JSON.stringify({ findings, files: files.map((file) => file.patch) })).toBe(snapshot);
  });
});

describe("foldCommentsIntoBody", () => {
  it("moves every comment into the body before the footer and keeps the marker last", () => {
    const inline = [
      finding({ issue: "First inline." }),
      finding({ file: "src/app/api/analyze/route.ts", line: 122, endLine: 124, issue: "Range inline." }),
    ];
    const outside = finding({ file: "package.json", issue: "Outside the diff." });
    const built = build([...inline, outside], { simulated: true });
    const payloadCopy = structuredClone(built.payload);

    const folded = foldCommentsIntoBody(built.payload);
    expect(built.payload).toEqual(payloadCopy);
    expect(folded.comments).toEqual([]);
    expect(folded.commit_id).toBe(HEAD_SHA);
    expect(folded.event).toBe("COMMENT");
    for (const entry of [...inline, outside]) expect(folded.body).toContain(entry.issue);

    const [, section] = folded.body.split(`\n\n${FOLDED_HEADING}\n\n`);
    expect(section).toContain("#### `README.md:25`");
    expect(section).toContain("#### `src/app/api/analyze/route.ts:122-124`");
    expect(section).toContain(`${SIMULATED_COMMENT_PREFIX} **Warning - bug**`);
    expect(folded.body.indexOf(FOLDED_HEADING)).toBeLessThan(folded.body.indexOf("\n---\n\nProvider: "));
    expect(folded.body.endsWith(reviewMarker(HEAD_SHA))).toBe(true);
    expect(folded.body.split(reviewMarker(HEAD_SHA))).toHaveLength(2);
  });

  it("does not let a marker quoted in fixed code count after folding", () => {
    const quoted = finding({ fixedCode: `// ${reviewMarker(OTHER_SHA)}\n${reviewMarker(OTHER_SHA)}` });
    const folded = foldCommentsIntoBody(build([quoted]).payload);
    expect(hasReviewMarker(folded.body, HEAD_SHA)).toBe(true);
    expect(hasReviewMarker(folded.body, OTHER_SHA)).toBe(false);
  });

  it("caps the folded body and adds the marker to a body without one", () => {
    const many = Array.from({ length: 30 }, () => finding({ issue: "y".repeat(5_000) }));
    const folded = foldCommentsIntoBody(build(many).payload);
    expect(folded.body.length).toBeLessThanOrEqual(MAX_REVIEW_BODY_CHARS);
    expect(folded.body).toContain(TRUNCATED_NOTE);
    expect(hasReviewMarker(folded.body, HEAD_SHA)).toBe(true);

    const bare = foldCommentsIntoBody({
      commit_id: HEAD_SHA,
      event: "COMMENT",
      body: "Plain body",
      comments: [{ path: "a.ts", line: 3, side: "RIGHT", body: "Note." }],
    });
    expect(bare.body).toBe(
      `Plain body\n\n${FOLDED_HEADING}\n\n` +
        "GitHub did not accept these findings as inline comments, so they are listed here.\n\n" +
        `#### \`a.ts:3\`\n\nNote.\n\n${reviewMarker(HEAD_SHA)}`,
    );
  });
});
