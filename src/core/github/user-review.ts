/**
 * The review that a signed-in person posts to a pull request in their own name: builder, poster, and the search for one
 * whose arrival is not certain. What the GitHub App posts as a bot is in `review-comments.ts` and `post-review.ts`.
 *
 * The author of the pull request has a say in these texts, through the code that the model read. Under the name of a
 * maintainer they could do more than under the App's: approve a merge (`/approve`), start a workflow (`@claude`), or
 * vouch for a link. So on top of what the App's comments go through, here nothing in a text is hidden, no link hides its
 * address, no line starts with a command, and nobody is mentioned, not even in a code block.
 *
 * One request, never repeated: a second one could be a second review. Nothing here logs.
 */
import { z } from "zod";

import { RECORD_ID_PATTERN } from "../account/keys";
import { InputError } from "../errors";
import type { ReviewMode } from "../events";
import type { ProviderId } from "../llm/types";
import type { FindingWithId } from "../review/schema";
import type { Redactor } from "../runs/redact";
import type { ChangedFile } from "../source/types";
import { type GitHubClient, toSourceError } from "./client";
import { MAX_REVIEW_LIST_PAGES, REVIEW_LIST_PAGE_SIZE } from "./post-review";
import {
  bySeverity,
  fencedBlock,
  findingLocation,
  FOOTER_BREAK,
  hunksByChangedPath,
  inlineComment,
  inlinePlacement,
  lastLine,
  MAX_REVIEW_BODY_CHARS,
  OUTSIDE_DIFF_HEADING,
  OUTSIDE_DIFF_NOTE,
  type PullRequestReviewComment,
  type PullRequestReviewPayload,
  renderBodyEntry,
  renderFindingComment,
  reviewFooter,
  reviewMarker,
  SIMULATED_REVIEW_BANNER,
} from "./review-comments";

export const USER_REVIEW_TITLE = "## Findings from CodeReview AI";
/** Stands where a fixed code would have made a comment too long. */
export const CODE_LEFT_OUT = "Suggested code left out.";

export interface UserReviewInput {
  /** What the person selected. */
  findings: readonly FindingWithId[];
  /** `inline`: on their lines where the diff has them. `body`: all in the text of the review. */
  placement: "inline" | "body";
  simulated: boolean;
  provider: ProviderId | null;
  model: string | null;
  mode: ReviewMode;
  /** Of the pull request at `headSha`. Not needed for `body`. */
  changedFiles: readonly ChangedFile[] | null;
  /** The commit that was reviewed, which must be the newest one of the pull request. */
  headSha: string;
  /** Tells this post from every other one. */
  postId: string;
  /** Removes secrets from one text. */
  redact: Redactor;
}

/**
 * The payload with every finding that was selected. The text of the review is never cut, so it can be too long for GitHub
 * (`fitsGitHub`): the person then selects fewer, instead of missing some.
 */
export function buildUserReview(input: UserReviewInput): PullRequestReviewPayload {
  const { findings, placement, simulated, headSha, postId } = input;
  const marker = userReviewMarker(postId, headSha);
  // Secrets go first. Afterwards, `[REDACTED]` could become the text of a link that starts right behind it.
  const clean = (text: string) => input.redact(showHidden(text));
  const hunks = hunksByChangedPath(placement === "inline" ? input.changedFiles : null);

  const comments: PullRequestReviewComment[] = [];
  const listed: string[] = [];
  for (const finding of bySeverity(findings)) {
    const cleaned = mapTexts(finding, clean);
    const comment = renderUserComment(cleaned, simulated);
    // The place is looked up by the path as GitHub writes it, and only what stands in a text is cleaned.
    const place = inlinePlacement(finding, hunks);
    if (place === null) listed.push(renderBodyEntry(findingLocation(cleaned), comment));
    else comments.push(inlineComment(place, comment));
  }

  const sections = [USER_REVIEW_TITLE];
  if (simulated) sections.push(SIMULATED_REVIEW_BANNER);
  sections.push(introduction(findings.length, simulated));
  if (placement === "inline" && listed.length > 0) sections.push(OUTSIDE_DIFF_HEADING, OUTSIDE_DIFF_NOTE);
  sections.push(...listed);
  const footer = reviewFooter({ ...input, model: input.model === null ? null : clean(input.model) });
  const body = `${sections.join("\n\n")}${FOOTER_BREAK}${footer}\n\n${marker}`;
  // Its hash is compared after it was stored, so the fields stand in the order of the stored form.
  return { commit_id: headSha, event: "COMMENT", body, comments };
}

/** Whether GitHub takes every text of the review. */
export function fitsGitHub({ body, comments }: PullRequestReviewPayload): boolean {
  return [body, ...comments.map((comment) => comment.body)].every((text) => text.length <= MAX_REVIEW_BODY_CHARS);
}

function introduction(count: number, simulated: boolean): string {
  const [what, they] = count === 1 ? ["1 finding", "It is"] : [`${count} findings`, "They are"];
  const origin = simulated ? "Check" : `${they} AI-generated: check`;
  const which = count === 1 ? "it before you act on it" : "each one before you act on it";
  return `${what}, selected by the person posting this. ${origin} ${which}.`;
}

/** Label, issue, suggestion and fixed code. Code that does not fit is left out whole, because half of it is no use. */
function renderUserComment(finding: FindingWithId, simulated: boolean): string {
  const { fixedCode } = finding;
  const prose = neutraliseProse(renderFindingComment({ ...finding, fixedCode: null }, simulated));
  if (fixedCode === null || fixedCode.trim() === "") return prose;
  const comment = `${prose}\n\n${codeBlock(fixedCode)}`;
  return comment.length <= MAX_REVIEW_BODY_CHARS ? comment : `${prose}\n\n${CODE_LEFT_OUT}`;
}

/* ---- Text that is safe under a person's name ----------------------------------------------------------------------- */

const REPLACEMENT_CHAR = "\ufffd";
const ZWSP = "\u200b";

// Everything that a reader does not see, or that breaks a line where nobody expects it: format characters (zero width,
// direction marks, tags), variation selectors and fillers, half surrogate pairs, the two Unicode line separators. The
// one that turns a sign into an emoji stays, once per sign.
const HIDDEN =
  /(\p{Extended_Pictographic}\ufe0f?)|[\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/gu;

/** Hidden characters show as U+FFFD, so the preview has nothing in it that a person cannot see. */
function showHidden(text: string): string {
  return text.replace(HIDDEN, (_, emoji: string | undefined) => emoji ?? REPLACEMENT_CHAR);
}

function mapTexts(finding: FindingWithId, change: (text: string) => string): FindingWithId {
  const entries = Object.entries(finding).map(([name, value]) => [name, typeof value === "string" ? change(value) : value]);
  return Object.fromEntries(entries) as FindingWithId;
}

/**
 * For text that went through `sanitizeMarkdown`. The zero-width spaces are ours, so they are the only hidden characters:
 *
 * - before a `/` at the start of a line: bots read `/approve` there as a command, whoever wrote it;
 * - between `]` and `(`, `[` or `:`: `[text](address)` stays as written, and GitHub links the visible address;
 * - after a `\` before a letter: a formula cannot name a link either (`$\href{address}{text}$`).
 */
function neutraliseProse(markdown: string): string {
  return markdown
    .replace(/^([^\S\n]*)\//gm, `$1${ZWSP}/`)
    .replace(/\](?=[([:])/g, `]${ZWSP}`)
    .replace(/\\(?=[A-Za-z])/g, `\\${ZWSP}`);
}

/** `@` before a letter or digit, or a line that starts with `/` and one. `//` and `/*` are comments, not commands. */
const COMMAND_IN_CODE = /@[\p{L}\p{N}]|^[^\S\n]*\/[\p{L}\p{N}]/mu;

/**
 * Bots look at code blocks too, and here a zero-width space would end up in what people copy. So code with a mention or
 * a command is written as HTML, where `&#64;` reads and copies as `@` without being one in the source.
 */
function codeBlock(code: string): string {
  const fence = fencedBlock(code);
  if (!COMMAND_IN_CODE.test(fence)) return fence;
  const content = fence.slice(fence.indexOf("\n") + 1, fence.lastIndexOf("\n"));
  const html = content
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/@/g, "&#64;")
    .replace(/^([^\S\n]*)\//gm, "$1&#47;");
  return `<pre><code>${html}</code></pre>`;
}

/* ---- Marker -------------------------------------------------------------------------------------------------------- */

/** The last line of every review posted here. It finds the review again when GitHub's answer got lost. */
export function userReviewMarker(postId: string, commitId: string): string {
  if (!RECORD_ID_PATTERN.test(postId)) throw new InputError("The post id is not valid.");
  // Throws for anything but a full commit id.
  reviewMarker(commitId);
  return `<!-- codereview-ai:posted id=${postId} commit=${commitId} -->`;
}

/* ---- GitHub -------------------------------------------------------------------------------------------------------- */

interface PullRequestRef {
  /** Acts as the person. */
  client: GitHubClient;
  owner: string;
  repo: string;
  number: number;
  signal: AbortSignal;
}

/** Shown to people as a link, so nothing but an address on GitHub will do. */
const ReviewUrlSchema = z.url().startsWith("https://github.com/").max(2_000);
const reviewId = z.number().int().positive();
const PostedReviewSchema = z.object({ id: reviewId, html_url: ReviewUrlSchema });

/** Why GitHub did not take a review, in the words of the account API. */
export type PostRefusal =
  | "moved"
  | "positions_rejected"
  | "pending_review"
  | "github_reauth"
  | "cannot_post"
  | "github_limited"
  /** The request was not sent. */
  | "unavailable";

export type PostUserReviewResult =
  | { status: "posted"; url: string }
  /** GitHub created nothing. */
  | { status: "refused"; reason: PostRefusal }
  /** There may be a review now, or not. */
  | { status: "unknown" };

/**
 * Sends the review, once, exactly as it is. Never throws: whatever goes wrong, the caller has to know whether a review may
 * exist now. A redirect is not followed, because the review would go to another repository than the one people saw.
 */
export async function postUserReview({
  client,
  owner,
  repo,
  number,
  payload,
  signal,
}: PullRequestRef & { payload: PullRequestReviewPayload }): Promise<PostUserReviewResult> {
  if (signal.aborted) return { status: "refused", reason: "unavailable" };
  const { comments, ...review } = payload;
  try {
    const { status, data } = await client.pulls.createReview({
      owner,
      repo,
      pull_number: number,
      ...review,
      ...(comments.length > 0 ? { comments } : {}),
      request: { redirect: "manual", signal },
    });
    // Some runtimes hide the status of a redirect that is not followed, and say 0.
    if (Number(status) < 200 || Number(status) >= 300) return { status: "refused", reason: "moved" };
    const created = PostedReviewSchema.safeParse(data);
    return created.success ? { status: "posted", url: created.data.html_url } : { status: "unknown" };
  } catch (error) {
    const reason = refusalOf(error, comments.length > 0);
    return reason === null ? { status: "unknown" } : { status: "refused", reason };
  }
}

/** Null when the failure does not say that nothing was created: no answer, a server error, a timeout. */
function refusalOf(error: unknown, hasLineComments: boolean): PostRefusal | null {
  if (!(error instanceof Error) || error.name !== "HttpError") return null;
  const { status, response } = error as Error & { status: number; response?: unknown };
  // Octokit reports a broken connection as a 500 without a response.
  if (response === undefined || status >= 500 || status === 408) return null;
  if (status < 400) return "moved";
  if (status === 401) return "github_reauth";
  if (toSourceError(error, { authenticated: true }).kind === "rate_limit") return "github_limited";
  if (status !== 422) return "cannot_post";
  // GitHub has one status for all of these. Without the words, the line comments are the most likely reason.
  if (/submitted too quickly/i.test(error.message)) return "github_limited";
  if (/pending review/i.test(error.message)) return "pending_review";
  return hasLineComments ? "positions_rejected" : "cannot_post";
}

export type FindUserReviewResult =
  | { status: "found"; url: string }
  | { status: "absent" }
  /** There are more reviews than were read. */
  | { status: "unknown" };

const ListedReviewSchema = z.object({
  id: reviewId,
  user: z.object({ id: z.number() }).nullish(),
  body: z.string().nullish(),
  html_url: ReviewUrlSchema.optional().catch(undefined),
});

/**
 * Looks for the review of one post on the pull request. Only one by the account itself counts, whatever its name is by
 * now: anybody can copy a marker. Throws what `toSourceError` makes of a failed request.
 */
export async function findUserReview({
  client,
  owner,
  repo,
  number,
  accountId,
  postId,
  commitId,
  signal,
}: PullRequestRef & { accountId: string; postId: string; commitId: string }): Promise<FindUserReviewResult> {
  const marker = userReviewMarker(postId, commitId);
  for (let page = 1; page <= MAX_REVIEW_LIST_PAGES; page += 1) {
    const reviews = await listReviews(page);
    const own = reviews.find(({ user, body }) => String(user?.id) === accountId && lastLine(body ?? "") === marker);
    if (own !== undefined) {
      const url = own.html_url ?? `https://github.com/${owner}/${repo}/pull/${number}#pullrequestreview-${own.id}`;
      return { status: "found", url };
    }
    if (reviews.length < REVIEW_LIST_PAGE_SIZE) return { status: "absent" };
  }
  return { status: "unknown" };

  async function listReviews(page: number): Promise<z.infer<typeof ListedReviewSchema>[]> {
    try {
      const { data } = await client.pulls.listReviews({
        owner,
        repo,
        pull_number: number,
        per_page: REVIEW_LIST_PAGE_SIZE,
        page,
        request: { signal },
      });
      return z.array(ListedReviewSchema).parse(data);
    } catch (error) {
      throw toSourceError(error, { authenticated: true, signal });
    }
  }
}
