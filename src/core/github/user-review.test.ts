import { describe, expect, it } from "vitest";

import { InputError } from "../errors";
import type { FindingWithId } from "../review/schema";
import { createRedactor } from "../runs/redact";
import type { ChangedFile } from "../source/types";
import { createGitHubClient } from "./client";
import {
  type PullRequestReviewPayload,
  renderFindingComment,
  reviewMarker,
  SIMULATED_COMMENT_PREFIX,
  SIMULATED_REVIEW_BANNER,
} from "./review-comments";
import {
  buildUserReview,
  CODE_LEFT_OUT,
  findUserReview,
  fitsGitHub,
  postUserReview,
  USER_REVIEW_TITLE,
  type UserReviewInput,
  userReviewMarker,
} from "./user-review";

const HEAD = "a9c2f7f811d69645b124b4553b378d1f93051f39";
const POST_ID = "k3--J_aB9xQ2mN7pL5vR8w";
const ME = "583231";
const ZWSP = "\u200b";
const MARKER = `<!-- codereview-ai:posted id=${POST_ID} commit=${HEAD} -->`;

const FILE: ChangedFile = {
  path: "src/auth.ts",
  previousPath: null,
  status: "modified",
  additions: 3,
  deletions: 0,
  patch: "@@ -10,2 +10,5 @@\n a\n+b\n+c\n+d\n e",
};

const finding = (overrides: Partial<FindingWithId> = {}): FindingWithId => ({
  id: "f1",
  category: "security",
  severity: "critical",
  file: "src/auth.ts",
  line: 11,
  endLine: null,
  issue: "The signature is never checked.",
  suggestion: "Verify it.",
  fixedCode: null,
  ...overrides,
});

const build = (findings: FindingWithId[], overrides: Partial<UserReviewInput> = {}): PullRequestReviewPayload =>
  buildUserReview({
    findings,
    placement: "inline",
    simulated: false,
    provider: "anthropic",
    model: "claude-opus-5-5",
    mode: "multi-agent",
    changedFiles: [FILE],
    headSha: HEAD,
    postId: POST_ID,
    redact: createRedactor([]),
    ...overrides,
  });

const texts = ({ body, comments }: PullRequestReviewPayload) => [body, ...comments.map((comment) => comment.body)];

describe("buildUserReview", () => {
  it.each([
    ["bug", "Bug"],
    ["security", "Security"],
    ["performance", "Performance"],
    ["best_practice", "Best practice"],
    ["refactoring", "Refactoring"],
  ] as const)("names the category %s as people read it, unlike the comments of the App", (category, name) => {
    const [reported] = [finding({ category, line: null })];
    expect(build([reported]).body).toContain(`**Critical - ${name}**`);
    expect(renderFindingComment(reported, false)).toContain(`**Critical - ${category}**`);
  });

  it("puts findings on their lines and the others into the text, the critical ones first", () => {
    const payload = build([
      finding({ id: "f1", severity: "info", line: 11, endLine: 13, title: "Token is trusted" }),
      finding({ id: "f2", severity: "warning", file: "README.md", line: 3 }),
      finding({ id: "f3", line: 12, fixedCode: "verify(token);\n" }),
    ]);
    expect(payload).toEqual({
      commit_id: HEAD,
      event: "COMMENT",
      body: [
        USER_REVIEW_TITLE,
        "3 findings, selected by the person posting this. They are AI-generated: check each one before you act on it.",
        "### Findings outside the diff",
        "These findings are not on a line of the diff that GitHub accepts comments on, so they are listed here.",
        "#### `README.md:3`",
        "**Warning - Security**",
        "The signature is never checked.",
        "**Suggestion:** Verify it.",
        "---",
        "Provider: anthropic | Model: claude-opus-5-5 | Mode: multi-agent",
        MARKER,
      ].join("\n\n"),
      comments: [
        {
          path: "src/auth.ts",
          line: 12,
          side: "RIGHT",
          body: "**Critical - Security**\n\nThe signature is never checked.\n\n**Suggestion:** Verify it.\n\n```\nverify(token);\n```",
        },
        {
          path: "src/auth.ts",
          line: 13,
          side: "RIGHT",
          start_line: 11,
          start_side: "RIGHT",
          body: "**Info - Security: Token is trusted**\n\nThe signature is never checked.\n\n**Suggestion:** Verify it.",
        },
      ],
    });
  });

  it("puts everything into the text when asked to, without a word about the diff", () => {
    const { body, comments } = build([finding(), finding({ id: "f2", line: 12 })], { placement: "body" });
    expect(comments).toEqual([]);
    expect(body).toContain("#### `src/auth.ts:11`");
    expect(body).toContain("#### `src/auth.ts:12`");
    expect(body).not.toContain("outside the diff");
  });

  it("finds the line by the path as GitHub writes it, and cleans only what is read", () => {
    const path = "src/a\u200bb @claude.ts";
    const findings = [finding({ file: path }), finding({ id: "f2", file: path, line: 99 })];
    const { body, comments } = build(findings, { changedFiles: [{ ...FILE, path }] });
    expect(comments.map((comment) => comment.path)).toEqual([path]);
    expect(body).toContain(`#### \`src/a\ufffdb @${ZWSP}claude.ts:99\``);
  });

  it("speaks of one finding as one, and does not call a simulated one AI-generated", () => {
    expect(build([finding()]).body).toContain(
      "1 finding, selected by the person posting this. It is AI-generated: check it before you act on it.",
    );
    const { body, comments } = build([finding()], { simulated: true, provider: "mock", model: "mock" });
    expect(body).toContain(SIMULATED_REVIEW_BANNER);
    expect(body).toContain("1 finding, selected by the person posting this. Check it before you act on it.");
    expect(body).not.toContain("AI-generated");
    expect(comments[0].body.startsWith(`${SIMULATED_COMMENT_PREFIX} **Critical`)).toBe(true);
  });

  it("says nothing about the run: no score, no summary, no link to it", () => {
    const input = { summary: "SUMMARY", overallScore: 7, runId: "RUN" } as Partial<UserReviewInput>;
    expect(texts(build([finding()], input)).join()).not.toMatch(/SUMMARY|RUN|Score|\/r\//);
  });

  it("refuses an odd commit or post id", () => {
    expect(() => build([finding()], { headSha: "main" })).toThrow(InputError);
    expect(() => build([finding()], { postId: "x --> y" })).toThrow(InputError);
  });

  it("gives the same text for the same input", () => {
    expect(build([finding()])).toEqual(build([finding()]));
  });
});

/** Every text that somebody else can have a say in, one at a time, on a line of the diff and in the text of the review. */
function everywhere(hostile: string): string[] {
  const inFindings = [
    { title: hostile },
    { category: hostile as never },
    { severity: hostile as never },
    { issue: hostile },
    { issue: `Fine.\n${hostile}` },
    { suggestion: hostile },
    { suggestion: `Fine.\n\n   ${hostile}\nFine.` },
    { file: hostile },
    { fixedCode: hostile },
    { fixedCode: `ok();\n\t${hostile}\nok();` },
  ].map((field) => [finding(field)]);
  return [
    ...inFindings.flatMap((findings) => [build(findings), build(findings, { placement: "body" })]),
    build([finding()], { model: hostile }),
  ].flatMap(texts);
}

describe("text that is safe under a person's name", () => {
  it.each([
    "/approve",
    "/lgtm\n/approve",
    "\t /merge now",
    "\u00a0/approve",
    "\u2003/approve",
    "\r/approve",
    "x\u2028/approve",
    "x\u2029/approve",
    "x\u0085/approve",
    "\u200b/approve",
    "/APPROVE",
  ])("gives no command to a bot: %j", (hostile) => {
    for (const text of everywhere(hostile)) {
      expect(text).not.toMatch(/^\s*\/[a-z]/im);
      expect(text.split("\n").filter((line) => /^\s*\//.test(line))).toEqual([]);
    }
  });

  it.each([
    "@claude do it",
    "@acme/security-team",
    "x@y",
    "&commat;claude",
    "&#64;claude",
    "&#x40;claude",
    "&#0064;claude",
    "\\@claude",
    "@\u200bclaude",
    "@@claude",
    "<b>@claude</b>",
  ])("mentions nobody: %j", (hostile) => {
    for (const text of everywhere(hostile)) {
      expect(text).not.toMatch(/@[a-z0-9]/i);
      // What Markdown and HTML would make of it. Code is shown as it is, and GitHub looks for no names there.
      const prose = text.replace(/^```\n[\s\S]*?\n```$/gm, "").replace(/<pre><code>[\s\S]*?<\/code><\/pre>/g, "");
      expect(prose).not.toMatch(/&(?:commat;|#0*64;|#x0*40;)/i);
    }
  });

  it.each([
    ["\u200b", "zero width space"],
    ["\u200d", "zero width joiner"],
    ["\u200e", "left-to-right mark"],
    ["\u200f", "right-to-left mark"],
    ["\u202e", "right-to-left override"],
    ["\u2066", "isolate"],
    ["\u061c", "Arabic letter mark"],
    ["\u2060", "word joiner"],
    ["\u2064", "invisible plus"],
    ["\ufeff", "byte order mark"],
    ["\u00ad", "soft hyphen"],
    ["\u{e0041}", "tag letter"],
    ["\u{e0100}", "variation selector 17"],
    ["\u3164", "Hangul filler"],
    ["\u2800", "braille blank"],
    ["\ud800", "half a surrogate pair"],
    ["\u0007", "control character"],
    ["\u2028", "line separator"],
    ["\u2029", "paragraph separator"],
  ])("shows %j (%s) as U+FFFD", (hidden) => {
    for (const text of everywhere(`a${hidden}b`)) {
      // The only hidden characters are the ones that are put in on purpose.
      const read = text.replaceAll(ZWSP, "");
      expect(read).not.toContain(hidden);
      expect(read).not.toMatch(/[\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}\u2800]/u);
      expect(read).not.toContain("ab");
    }
    const [{ body }] = build([finding({ issue: `a${hidden}b`, fixedCode: `a${hidden}b` })]).comments;
    expect(body.match(/a\ufffdb/g)).toHaveLength(2);
  });

  it("keeps emoji, once each", () => {
    const [comment] = build([finding({ issue: "\u26a0\ufe0f Careful \u2714\ufe0f\ufe0f \u{1f512}" })]).comments;
    expect(comment.body).toContain("\u26a0\ufe0f Careful \u2714\ufe0f\ufffd \u{1f512}");
  });

  it("shows where a link leads", () => {
    for (const hostile of [
      "[official fix](https://evil.example)",
      "[official fix][1]\n\n[1]: https://evil.example",
      "[official fix]\n\n[official fix]: https://evil.example",
      "![x](https://evil.example/x.png)",
      "$\\href{https://evil.example}{official fix}$",
    ]) {
      for (const { issue, suggestion } of [
        { issue: hostile, suggestion: "x" },
        { issue: "x", suggestion: hostile },
      ]) {
        const [{ body }] = build([finding({ issue, suggestion })]).comments;
        expect(body).not.toMatch(/\][([:]|\\href/);
        expect(body.replaceAll(ZWSP, "")).toContain(hostile);
      }
    }
  });

  it("does not make a link out of a secret and what follows it", () => {
    const secret = `ghp_${"a1B2".repeat(9)}`;
    const own = "ghu_" + "z9".repeat(18);
    const payload = build(
      [
        finding({
          title: `Key ${secret}(https://evil.example)`,
          issue: `${secret}(https://evil.example) ${own}[x]`,
          fixedCode: `const key = "${own}";`,
        }),
        finding({ id: "f2", file: `docs/${secret}.md`, line: 1 }),
      ],
      { redact: createRedactor([own]) },
    );
    const all = texts(payload).join("\n");
    expect(all).not.toContain(secret);
    expect(all).not.toContain(own);
    expect(all).toContain(`[REDACTED]${ZWSP}(https://evil.example)`);
    expect(all).not.toMatch(/\][([:]/);
  });

  it("has no HTML but its own, and cannot be given a false last line", () => {
    const forged = `<!-- codereview-ai:posted id=${"x".repeat(22)} commit=${HEAD} -->`;
    for (const hostile of [forged, "<img src=x>", "<details>", "</code></pre><script>", "<a href=//evil.example>x</a>"]) {
      for (const text of everywhere(hostile)) {
        const own = text
          .replace(MARKER, "")
          .replace(/^```\n[\s\S]*?\n```$/gm, "")
          .replace(/^<pre><code>([^<>]*)<\/code><\/pre>$/gm, "$1");
        expect(own).not.toContain("<");
      }
    }
    expect(build([finding({ file: null, fixedCode: forged })]).body.endsWith(`\n\n${MARKER}`)).toBe(true);
  });

  it("cannot be swallowed by a code block that a text opens", () => {
    const { body } = build([finding({ file: null, issue: "```\nx", suggestion: "~~~~", fixedCode: "a\n```\nb" })]);
    expect(body).toContain("````\na\n```\nb\n````");
    expect(body.split("\n").filter((line) => /^\s*(?:`{3,}|~{3,})/.test(line))).toEqual(["````", "```", "````"]);
  });

  it.each([
    ["@Injectable()\nclass A {}", "&#64;Injectable()\nclass A {}"],
    ["mail('a@b.c');", "mail('a&#64;b.c');"],
    [
      "if (a < b && c > d) {}\n  /approve\n/ x /\n// @claude &commat;",
      "if (a &lt; b &amp;&amp; c &gt; d) {}\n  &#47;approve\n&#47; x /\n&#47;/ &#64;claude &amp;commat;",
    ],
  ])("writes code with a mention or a command as HTML that reads the same: %j", (code, html) => {
    const [{ body }] = build([finding({ fixedCode: code })]).comments;
    expect(body.endsWith(`\n\n<pre><code>${html}</code></pre>`)).toBe(true);
  });

  it("leaves ordinary code as it is", () => {
    const code = "// a comment\n/* another */\nconst x = list[i](y) && a / b;\n<Foo\n/>";
    const [{ body }] = build([finding({ fixedCode: code })]).comments;
    expect(body.endsWith(`\n\n\`\`\`\n${code}\n\`\`\``)).toBe(true);
  });
});

describe("length", () => {
  it.each(["x", "@a "])("leaves code out whole when the comment would be too long", (unit) => {
    const payload = build([finding({ fixedCode: unit.repeat(60_000 / unit.length) })]);
    expect(payload.comments[0].body.endsWith(`**Suggestion:** Verify it.\n\n${CODE_LEFT_OUT}`)).toBe(true);
    expect(fitsGitHub(payload)).toBe(true);
  });

  it("never leaves a finding out, and says when the text is too long", () => {
    const long = (id: string) => finding({ id, issue: `${id} ${"x".repeat(25_000)} end-${id}` });
    const two = build([long("f1"), long("f2")], { placement: "body" });
    expect(fitsGitHub(two)).toBe(true);
    const three = build([long("f1"), long("f2"), long("f3")], { placement: "body" });
    expect(fitsGitHub(three)).toBe(false);
    expect(three.body).toContain("end-f3");
    expect(three.body.endsWith(MARKER)).toBe(true);
    // Zero-width spaces count.
    expect(fitsGitHub(build([finding({ issue: "](".repeat(29_000) })]))).toBe(false);
  });

  it("stays fast for texts made to be slow", () => {
    const started = performance.now();
    for (const unit of [" ", "\n", "/", "]", "\\", "@", "&", "\u200b", "\ufe0f", "`", "[", "\u26a0"]) {
      for (const end of ["", "!"]) {
        const text = unit.repeat(100_000) + end;
        build([finding({ issue: text, fixedCode: text })]);
      }
    }
    expect(performance.now() - started).toBeLessThan(3_000);
  });
});

/* ---- GitHub -------------------------------------------------------------------------------------------------------- */

const REVIEW_URL = "https://github.com/acme/api/pull/7#pullrequestreview-99";
const CREATED = { id: 99, html_url: REVIEW_URL };

interface Sent {
  url: string;
  method: string;
  redirect?: string;
  body: string | null;
}

function github(answer: () => Promise<Response> | Response) {
  const sent: Sent[] = [];
  const client = createGitHubClient({
    fetch: async (input, init) => {
      init?.signal?.throwIfAborted();
      const body = typeof init?.body === "string" ? init.body : null;
      sent.push({ url: String(input), method: init?.method ?? "GET", redirect: init?.redirect, body });
      return answer();
    },
  });
  const signal = new AbortController().signal;
  const ref = { client, owner: "acme", repo: "api", number: 7, signal };
  return { sent, ref };
}

const answer =
  (status: number, body: unknown = {}, headers: Record<string, string> = {}) =>
  () =>
    Response.json(body, { status, headers });

describe("postUserReview", () => {
  const payload = build([finding()]);
  const textOnly = build([finding()], { placement: "body" });

  it("sends the payload once, exactly as it is, and follows no redirect", async () => {
    const { sent, ref } = github(answer(200, CREATED));
    expect(await postUserReview({ ...ref, payload })).toEqual({ status: "posted", url: REVIEW_URL });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      method: "POST",
      url: "https://api.github.com/repos/acme/api/pulls/7/reviews",
      redirect: "manual",
    });
    expect(JSON.parse(sent[0].body ?? "")).toEqual(payload);
    expect(payload.event).toBe("COMMENT");
  });

  it("leaves the list of comments out when there are none", async () => {
    const { sent, ref } = github(answer(200, CREATED));
    await postUserReview({ ...ref, payload: textOnly });
    expect(JSON.parse(sent[0].body ?? "")).toEqual({ commit_id: HEAD, event: "COMMENT", body: textOnly.body });
  });

  const validation = (message: string) => ({ message: "Unprocessable Entity", errors: [message] });
  it.each([
    [301, {}, {}, "moved"],
    [302, {}, {}, "moved"],
    [307, {}, {}, "moved"],
    [308, {}, {}, "moved"],
    [400, {}, {}, "cannot_post"],
    [401, {}, {}, "github_reauth"],
    [403, { message: "Resource not accessible by integration" }, {}, "cannot_post"],
    [403, {}, { "x-ratelimit-remaining": "0" }, "github_limited"],
    [403, {}, { "retry-after": "60" }, "github_limited"],
    [403, { message: "You have exceeded a secondary rate limit" }, {}, "github_limited"],
    [404, {}, {}, "cannot_post"],
    [410, {}, {}, "cannot_post"],
    [422, validation("Line could not be resolved"), {}, "positions_rejected"],
    [422, validation("was submitted too quickly"), {}, "github_limited"],
    [422, validation("User can only have one pending review per pull request"), {}, "pending_review"],
    [429, {}, {}, "github_limited"],
  ])("knows that nothing was created after %i %j %j", async (status, body, headers, reason) => {
    const { sent, ref } = github(answer(status, body, headers as Record<string, string>));
    expect(await postUserReview({ ...ref, payload })).toEqual({ status: "refused", reason });
    expect(sent).toHaveLength(1);
  });

  it("does not offer one comment instead when it was one comment", async () => {
    const { ref } = github(answer(422, { message: "Validation Failed" }));
    expect(await postUserReview({ ...ref, payload: textOnly })).toEqual({ status: "refused", reason: "cannot_post" });
  });

  it.each([
    ["a server error", answer(500)],
    ["a bad gateway", answer(502)],
    ["a timeout at GitHub", answer(408)],
    ["success without an id", answer(200, { html_url: REVIEW_URL })],
    ["success with an id as text", answer(200, { ...CREATED, id: "99" })],
    ["success without an address", answer(201, { id: 99 })],
    ["an address elsewhere", answer(200, { ...CREATED, html_url: "https://github.com.evil.example/x" })],
    ["a script as the address", answer(200, { ...CREATED, html_url: "javascript:alert(1)" })],
    ["no content", () => new Response(null, { status: 204 })],
    ["success that is no JSON", () => new Response("<html>", { headers: { "content-type": "text/html" } })],
    [
      "a broken connection",
      () => {
        throw new TypeError("fetch failed");
      },
    ],
  ])("does not know after %s", async (_, reply) => {
    const { sent, ref } = github(reply);
    expect(await postUserReview({ ...ref, payload })).toEqual({ status: "unknown" });
    expect(sent).toHaveLength(1);
  });

  it("does not know after its time ran out, and sends nothing when it had run out before", async () => {
    const { sent, ref } = github(() => {
      throw new DOMException("late", "TimeoutError");
    });
    expect(await postUserReview({ ...ref, payload })).toEqual({ status: "unknown" });
    const late = { ...ref, payload, signal: AbortSignal.abort() };
    expect(await postUserReview(late)).toEqual({ status: "refused", reason: "unavailable" });
    expect(sent).toHaveLength(1);
  });
});

describe("findUserReview", () => {
  const review = (id: number, overrides: object = {}) => ({
    id,
    user: { id: Number(ME), login: "octocat" },
    body: `Text\n\n${MARKER}`,
    html_url: `https://github.com/acme/api/pull/7#pullrequestreview-${id}`,
    ...overrides,
  });
  const look = (pages: unknown[][]) => {
    const { sent, ref } = github(() => Response.json(pages[sent.length - 1] ?? []));
    return findUserReview({ ...ref, accountId: ME, postId: POST_ID, commitId: HEAD }).then((result) => ({ result, sent }));
  };
  const others = (count: number) => Array.from({ length: count }, (_, id) => review(id + 1, { body: "Looks good" }));

  it("finds the review by the account's id, whatever its name is by now", async () => {
    const { result } = await look([[...others(3), review(9, { user: { id: Number(ME), login: "new-name" } })]]);
    expect(result).toEqual({ status: "found", url: "https://github.com/acme/api/pull/7#pullrequestreview-9" });
  });

  it.each([
    ["somebody else's with the same marker", { user: { id: 1, login: "octocat" } }],
    ["one of a deleted account", { user: null }],
    ["another post", { body: `Text\n\n${userReviewMarker("A".repeat(22), HEAD)}` }],
    ["the same post on another commit", { body: `Text\n\n${userReviewMarker(POST_ID, "b".repeat(40))}` }],
    ["the App's marker", { body: reviewMarker(HEAD) }],
    ["a marker that is quoted", { body: `${MARKER}\n\nIs this yours?` }],
    ["no text", { body: null }],
  ])("does not take %s for it", async (_, overrides) => {
    expect((await look([[review(9, overrides)]])).result).toEqual({ status: "absent" });
  });

  it("reads three pages, and does not say no when there are more", async () => {
    const third = await look([others(100), others(100), [...others(99), review(300)]]);
    expect(third.result).toMatchObject({ status: "found" });
    expect(third.sent.map(({ url }) => new URL(url).search)).toEqual([
      "?per_page=100&page=1",
      "?per_page=100&page=2",
      "?per_page=100&page=3",
    ]);
    expect((await look([others(100), others(100), others(99)])).result).toEqual({ status: "absent" });
    const full = await look([others(100), others(100), others(100), [review(301)]]);
    expect(full.result).toEqual({ status: "unknown" });
    expect(full.sent).toHaveLength(3);
  });

  it("makes the address itself when GitHub's is no address on GitHub", async () => {
    const { result } = await look([[review(9, { html_url: "https://evil.example" })]]);
    expect(result).toEqual({ status: "found", url: "https://github.com/acme/api/pull/7#pullrequestreview-9" });
  });

  it("throws when GitHub does not answer with a list", async () => {
    for (const reply of [answer(502), answer(200, { message: "no list" }), answer(200, [{ body: "no id" }])]) {
      const { ref } = github(reply);
      const lookup = findUserReview({ ...ref, accountId: ME, postId: POST_ID, commitId: HEAD });
      await expect(lookup).rejects.toMatchObject({ kind: "unavailable" });
    }
  });
});
