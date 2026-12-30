/**
 * Pull request review builder (P5-plan-07): turns a run report into one GitHub "create a review" payload. Pure: no
 * I/O, no clock, no randomness, so the same input always gives the same payload.
 *
 * - The event is always `COMMENT` (the App informs; it never approves or blocks a merge).
 * - A finding becomes an inline comment only where GitHub accepts one: a RIGHT-side line (added or context) inside a
 *   hunk of a changed, non-removed file; a `line..endLine` range becomes a multi-line comment only when both ends sit
 *   in the same hunk. Everything else, and every inline-eligible finding beyond `MAX_INLINE_COMMENTS`, is listed in the
 *   review body.
 * - Findings, summaries, categories, file names and model names are untrusted model or PR text: every such string goes
 *   through `sanitizeMarkdown` (no @-mention pings, no HTML or HTML comments, no images, no fence that could swallow
 *   the rest of the review), and a finding's title through `escapeInline`, so it stays plain words in its bold label.
 *   `fixedCode` is shown verbatim in a plain fenced block whose fence is longer than any backtick run inside it, never
 *   as a one-click `suggestion` block.
 * - Mock reviews carry the Simulated banner in the body and the `[Simulated]` prefix on every comment (P5-plan-09).
 * - The body ends with `reviewMarker(commitId)`, which the poster uses to post at most one review per head commit;
 *   `hasReviewMarker` accepts the marker only as the body's last line, so a forged marker inside a code block never
 *   counts.
 * - The body and every comment are capped at `MAX_REVIEW_BODY_CHARS` with a "(truncated)" note; a cut inside a code
 *   block closes the block. `foldCommentsIntoBody` moves every inline comment into the body (used after a 422).
 */
import { InputError } from "../errors";
import type { ReviewMode } from "../events";
import type { ProviderId } from "../llm/types";
import { type FindingWithId, SEVERITIES } from "../review/schema";
import type { ChangedFile } from "../source/types";

/** Longest review body and longest comment body, in characters (GitHub's limit is 65,536). */
export const MAX_REVIEW_BODY_CHARS = 60_000;

/** Most inline comments in one review; further inline-eligible findings are listed in the body. */
export const MAX_INLINE_COMMENTS = 30;

/** First line of every review body. */
export const REVIEW_TITLE = "## CodeReview AI review";

/** Body banner of a simulated (Mock) review, and only of those. */
export const SIMULATED_REVIEW_BANNER = "> **Simulated review** (Mock provider: pattern heuristics, not an AI review)";

/**
 * Prefix of every comment of a simulated review, and only of those. The brackets are escaped so the label renders as
 * the literal text `[Simulated]` and can never become a link through a reference definition in untrusted text.
 */
export const SIMULATED_COMMENT_PREFIX = "\\[Simulated\\]";

/** Note appended to a body or comment cut at `MAX_REVIEW_BODY_CHARS`. */
export const TRUNCATED_NOTE = "(truncated)";

/** Body heading of the findings that are not on a commentable diff line. */
export const OUTSIDE_DIFF_HEADING = "### Findings outside the diff";

/** The sentence under it. */
export const OUTSIDE_DIFF_NOTE =
  "These findings are not on a line of the diff that GitHub accepts comments on, so they are listed here.";

/** Body heading of the inline-eligible findings beyond `MAX_INLINE_COMMENTS`. */
export const OVERFLOW_HEADING = "### More findings";

/** Body heading `foldCommentsIntoBody` puts the folded inline comments under. */
export const FOLDED_HEADING = "### Findings";

/** `InputError` message for a commit id that is not a full commit sha. */
export const INVALID_COMMIT_ID_MESSAGE = "The commit id is not a full commit sha.";

/** The new-side (RIGHT) lines of one diff hunk. */
export interface DiffHunk {
  /** First new-side line, from the hunk header. */
  start: number;
  /** Last new-side line the header claims (`start + count - 1`; `start - 1` for a hunk with no new-side lines). */
  end: number;
  /** New-side line numbers of the hunk's `+` and context lines that are present in the patch. */
  lines: Set<number>;
}

/**
 * The run-report fields the review needs, named as in `RunReport` (`agent/report.ts`), so a report fits structurally
 * without this module importing it.
 */
export interface ReviewCommentInput {
  summary: string | null;
  overallScore: number | null;
  findings: readonly FindingWithId[];
  simulated: boolean;
  provider: ProviderId | null;
  model: string | null;
  mode: ReviewMode;
  droppedCount: number;
}

export interface BuildPullRequestReviewOptions {
  /** The pull request's changed files; null (no diff) lists every finding in the body. */
  changedFiles: readonly ChangedFile[] | null;
  /** The head commit sha the review is posted on (`info().ref` of the PR source). */
  commitId: string;
}

/** One inline comment of a review (GitHub REST "create a review for a pull request"). */
export interface PullRequestReviewComment {
  path: string;
  line: number;
  side: "RIGHT";
  start_line?: number;
  start_side?: "RIGHT";
  body: string;
}

/** The JSON body of `POST /repos/{owner}/{repo}/pulls/{number}/reviews`. */
export interface PullRequestReviewPayload {
  commit_id: string;
  event: "COMMENT";
  body: string;
  comments: PullRequestReviewComment[];
}

export interface BuiltPullRequestReview {
  payload: PullRequestReviewPayload;
  /** Number of inline comments (`payload.comments.length`). */
  inlineCount: number;
  /** Number of findings listed in the body (outside the diff, plus those beyond the inline limit). */
  bodyCount: number;
}

// ---------------------------------------------------------------------------------------------------------------
// Diff hunks

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function headerNumber(digits: string | undefined, fallback: number): number | null {
  if (digits === undefined) return fallback;
  const value = Number(digits);
  return Number.isSafeInteger(value) ? value : null;
}

interface OpenHunk {
  hunk: DiffHunk;
  next: number;
  oldLeft: number;
  newLeft: number;
}

/** A hunk from a header line, or null when the header is not a valid unified-diff hunk header. */
function openHunk(line: string): OpenHunk | null {
  const match = HUNK_HEADER.exec(line);
  if (!match) return null;
  const oldStart = headerNumber(match[1], 0);
  const oldCount = headerNumber(match[2], 1);
  const start = headerNumber(match[3], 0);
  const newCount = headerNumber(match[4], 1);
  if (oldStart === null || oldCount === null || start === null || newCount === null) return null;
  if ((oldCount > 0 && oldStart < 1) || (newCount > 0 && start < 1)) return null;
  if (!Number.isSafeInteger(start + newCount)) return null;
  const hunk: DiffHunk = { start, end: start + newCount - 1, lines: new Set() };
  return { hunk, next: start, oldLeft: oldCount, newLeft: newCount };
}

/** Consumes one body line of an open hunk; false when the line does not belong to it (the hunk then ends). */
function consumeHunkLine(open: OpenHunk, line: string): boolean {
  switch (line[0]) {
    case "+":
      if (open.newLeft === 0) return false;
      open.hunk.lines.add(open.next++);
      open.newLeft--;
      return true;
    case " ":
      if (open.newLeft === 0 || open.oldLeft === 0) return false;
      open.hunk.lines.add(open.next++);
      open.newLeft--;
      open.oldLeft--;
      return true;
    case "-":
      if (open.oldLeft === 0) return false;
      open.oldLeft--;
      return true;
    case "\\":
      // "\ No newline at end of file": belongs to no side.
      return true;
    default:
      return false;
  }
}

/**
 * The commentable new-side lines of a unified-diff patch (GitHub's `patch` field), one entry per `@@ -a,b +c,d @@`
 * hunk (counts optional, default 1). `+` and context lines count, `-` and `\ No newline at end of file` lines do not.
 * A hunk ends at its header's counts, at the next header, or at the first line that cannot belong to it (a garbled
 * line, or the truncation marker of a cut patch), so only lines that are really in the diff are returned. Null, empty
 * or garbled patches (no valid hunk header) give `[]`.
 */
export function commentableLines(patch: string | null): DiffHunk[] {
  if (typeof patch !== "string" || patch === "") return [];
  const hunks: DiffHunk[] = [];
  let open: OpenHunk | null = null;
  for (const raw of patch.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.startsWith("@@")) {
      open = openHunk(line);
      if (open) hunks.push(open.hunk);
      continue;
    }
    if (open && !consumeHunkLine(open, line)) open = null;
  }
  return hunks;
}

// ---------------------------------------------------------------------------------------------------------------
// Markdown safety

// C0 controls except tab and line feed, DEL, C1 controls, and the bidirectional embedding/override/isolate characters
// that can reorder what a reader sees.
const UNSAFE_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
/** The `&` of a character reference (`&#64;`, `&#x40;`, `&commat;`), which Markdown would decode. */
const CHARACTER_REFERENCE = /&(?=#\d|#x[0-9a-f]|[a-z][a-z0-9]{0,31};)/gi;
const REPLACEMENT_CHAR = "\ufffd";
const ZWSP = "\u200b";

/** Line breaks normalised to `\n`; control and bidi characters replaced with U+FFFD. */
function cleanText(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(UNSAFE_CHARS, REPLACEMENT_CHAR);
}

/**
 * Makes untrusted text (model output, PR-derived names) safe to render in a GitHub comment:
 * - `@name` -> `@\u200bname`: no user or team mention, so nobody is pinged (also stops e-mail autolinks);
 * - `&` before a character reference -> `&amp;`: `&commat;name` cannot turn into a mention, and `&lt;` reads as written;
 * - `<` -> `&lt;`: no HTML, no `<img>`, no HTML comment, so the review marker cannot be forged;
 * - runs of three or more backticks or tildes get a U+200B after their first character, so no code fence can open and
 *   swallow the rest of the review;
 * - `![` -> `!\u200b[`: no markdown image (a link stays a link);
 * - `#` before a digit -> `#\u200b`: no issue or pull request cross-reference;
 * - line breaks normalised; control and bidi characters replaced with U+FFFD.
 * Zero-width spaces are invisible, so the text reads the same.
 */
export function sanitizeMarkdown(text: string): string {
  return cleanText(text)
    .replace(/@(?!\u200b)/g, `@${ZWSP}`)
    .replace(CHARACTER_REFERENCE, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/`{3,}|~{3,}/g, (run) => `${run[0]}${ZWSP}${run.slice(1)}`)
    .replace(/!\[/g, `!${ZWSP}[`)
    .replace(/#(?=\d)/g, `#${ZWSP}`);
}

/** Sanitised text on one line (whitespace runs collapsed), for headings, labels and list positions. */
function sanitizeLine(text: string): string {
  return sanitizeMarkdown(text).replace(/\s+/g, " ").trim();
}

/**
 * Untrusted text as plain words inside a line of Markdown, for a finding's title in a bold label: sanitised, on one line,
 * and with every mark that could end the label or start a code span, emphasis, link or table cell escaped.
 */
export function escapeInline(text: string): string {
  return sanitizeLine(text).replace(/[\\`*_[\]~|]/g, "\\$&");
}

/** Longest run of `char` in `text`. */
function longestRun(text: string, char: string): number {
  let longest = 0;
  let current = 0;
  for (const c of text) {
    current = c === char ? current + 1 : 0;
    if (current > longest) longest = current;
  }
  return longest;
}

/** A code span around one line of sanitised text, delimited by more backticks than any run inside. */
function inlineCode(text: string): string {
  const content = sanitizeLine(text);
  const fence = "`".repeat(longestRun(content, "`") + 1);
  const pad = content.startsWith("`") || content.endsWith("`") || (content.startsWith(" ") && content.endsWith(" "));
  return pad ? `${fence} ${content} ${fence}` : `${fence}${content}${fence}`;
}

/** `code` verbatim (line breaks normalised, control characters replaced) in a plain fence longer than any run in it. */
export function fencedBlock(code: string): string {
  let content = cleanText(code);
  let end = content.length;
  while (end > 0 && content[end - 1] === "\n") end--;
  content = content.slice(0, end);
  const fence = "`".repeat(Math.max(3, longestRun(content, "`") + 1));
  return `${fence}\n${content}\n${fence}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Caps

/** Length of a cut at `end` that does not split a UTF-16 surrogate pair. */
function safeCut(text: string, end: number): number {
  if (end <= 0) return 0;
  const code = text.charCodeAt(end - 1);
  return code >= 0xd800 && code <= 0xdbff ? end - 1 : end;
}

/**
 * The fence still open at the end of `text`, or null. Fences only come from `fencedBlock` (sanitised text has no run
 * of three backticks): an opener is a line of three or more backticks; it closes on a line of at least as many.
 */
function openFence(text: string): string | null {
  let open: string | null = null;
  for (const line of text.split("\n")) {
    if (!/^`{3,}$/.test(line)) continue;
    if (open === null) open = line;
    else if (line.length >= open.length) open = null;
  }
  return open;
}

/** `text` cut to at most `max` characters with a `TRUNCATED_NOTE` paragraph; an open code block is closed first. */
function capMarkdown(text: string, max: number): string {
  if (text.length <= max) return text;
  const note = `\n\n${TRUNCATED_NOTE}`;
  let budget = max - note.length;
  for (;;) {
    const kept = text.slice(0, safeCut(text, Math.max(0, budget))).trimEnd();
    const fence = openFence(kept);
    const result = `${kept}${fence === null ? "" : `\n${fence}`}${note}`;
    if (result.length <= max || budget <= 0) return result;
    budget -= result.length - max;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Marker

const COMMIT_SHA = /^(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/;

/** The last non-blank line of a body: a marker counts only there, never where somebody quoted one. */
export function lastLine(body: string): string {
  return body.trimEnd().split(/\r?\n/).at(-1)?.trim() ?? "";
}

/** The hidden marker that ends every review body: `<!-- codereview-ai:review commit=<sha> -->`. */
export function reviewMarker(commitId: string): string {
  if (!COMMIT_SHA.test(commitId)) throw new InputError(INVALID_COMMIT_ID_MESSAGE);
  return `<!-- codereview-ai:review commit=${commitId} -->`;
}

/**
 * True iff the last non-blank line of `body` is exactly `reviewMarker(commitId)`. A marker anywhere else (for example
 * quoted in a code block) does not count; a missing body or an invalid sha gives false.
 */
export function hasReviewMarker(body: string | null | undefined, commitId: string): boolean {
  if (typeof body !== "string" || !COMMIT_SHA.test(commitId)) return false;
  return lastLine(body) === reviewMarker(commitId);
}

/** `body` without its trailing marker line, when it ends with one (trailing whitespace trimmed). */
function withoutMarker(body: string, commitId: string): string {
  const trimmed = body.trimEnd();
  if (!hasReviewMarker(trimmed, commitId)) return trimmed;
  const lastBreak = trimmed.lastIndexOf("\n");
  return lastBreak < 0 ? "" : trimmed.slice(0, lastBreak).trimEnd();
}

// The footer block (after a thematic break) that `buildPullRequestReview` ends every body with, before the marker.
export const FOOTER_BREAK = "\n\n---\n\n";
const FOOTER_START = "Provider: ";

/** Who ran the review, on one line. */
export function reviewFooter({ provider, model, mode }: Pick<ReviewCommentInput, "provider" | "model" | "mode">): string {
  return [
    `${FOOTER_START}${sanitizeLine(provider ?? "unknown")}`,
    `Model: ${sanitizeLine(model ?? "unknown")}`,
    `Mode: ${sanitizeLine(String(mode))}`,
  ].join(" | ");
}

/**
 * `content` capped so that the whole body fits `MAX_REVIEW_BODY_CHARS`, then the footer line (when there is one) and
 * the marker, so neither is ever cut.
 */
function finishBody(content: string, footer: string | null, commitId: string): string {
  const tail = `${footer === null ? "" : `${FOOTER_BREAK}${footer}`}\n\n${reviewMarker(commitId)}`;
  return `${capMarkdown(content, MAX_REVIEW_BODY_CHARS - tail.length)}${tail}`;
}

/** `body` (marker already removed) split into its content and its footer line, when it ends with a footer block. */
function splitFooter(body: string): { content: string; footer: string | null } {
  const at = body.lastIndexOf(`${FOOTER_BREAK}${FOOTER_START}`);
  if (at < 0) return { content: body, footer: null };
  const footer = body.slice(at + FOOTER_BREAK.length);
  return footer.includes("\n") ? { content: body, footer: null } : { content: body.slice(0, at), footer };
}

// ---------------------------------------------------------------------------------------------------------------
// Rendering

const SEVERITY_LABELS: Record<string, string> = { critical: "Critical", warning: "Warning", info: "Info" };

function severityRank(severity: string): number {
  const rank = (SEVERITIES as readonly string[]).indexOf(severity);
  return rank < 0 ? SEVERITIES.length : rank;
}

/** Critical first; findings of the same severity keep their order. */
export function bySeverity(findings: readonly FindingWithId[]): FindingWithId[] {
  return [...findings].sort((a, b) => severityRank(a.severity) - severityRank(b.severity));
}

function isLineNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

/** `file:line(-endLine)`, `file` alone without a line, `(no file)` without a file (raw, not yet sanitised). */
export function findingLocation(finding: FindingWithId): string {
  if (finding.file === null || finding.file === "") return "(no file)";
  if (!isLineNumber(finding.line)) return finding.file;
  const end = isLineNumber(finding.endLine) && finding.endLine > finding.line ? `-${finding.endLine}` : "";
  return `${finding.file}:${finding.line}${end}`;
}

/**
 * A comment body: label (with the title, if any), issue, suggestion and the fixed code, capped at
 * `MAX_REVIEW_BODY_CHARS`.
 */
export function renderFindingComment(finding: FindingWithId, simulated: boolean): string {
  const severity = SEVERITY_LABELS[finding.severity] ?? sanitizeLine(String(finding.severity));
  const title = finding.title === undefined ? "" : `: ${escapeInline(finding.title)}`;
  const label = `**${severity} - ${sanitizeLine(String(finding.category))}${title}**`;
  const parts = [simulated ? `${SIMULATED_COMMENT_PREFIX} ${label}` : label, sanitizeMarkdown(finding.issue).trim()];
  parts.push(`**Suggestion:** ${sanitizeMarkdown(finding.suggestion).trim()}`);
  if (typeof finding.fixedCode === "string" && finding.fixedCode.trim() !== "") {
    parts.push(fencedBlock(finding.fixedCode));
  }
  return capMarkdown(parts.join("\n\n"), MAX_REVIEW_BODY_CHARS);
}

/** A body entry: the location heading, then the rendered comment. */
export function renderBodyEntry(location: string, comment: string): string {
  return `#### ${inlineCode(location)}\n\n${comment}`;
}

export interface InlinePlacement {
  path: string;
  /** The last line of the comment. */
  line: number;
  /** The first line of a comment on several lines, else null. */
  startLine: number | null;
}

/** Where a finding can be commented inline, or null. */
export function inlinePlacement(
  finding: FindingWithId,
  hunksByPath: ReadonlyMap<string, readonly DiffHunk[]>,
): InlinePlacement | null {
  const { file, line, endLine } = finding;
  if (typeof file !== "string" || !isLineNumber(line)) return null;
  const hunk = hunksByPath.get(file)?.find((candidate) => candidate.lines.has(line));
  if (!hunk) return null;
  if (isLineNumber(endLine) && endLine > line && hunk.lines.has(endLine)) {
    return { path: file, line: endLine, startLine: line };
  }
  return { path: file, line, startLine: null };
}

export function inlineComment({ path, line, startLine }: InlinePlacement, body: string): PullRequestReviewComment {
  if (startLine === null) return { path, line, side: "RIGHT", body };
  return { path, line, side: "RIGHT", start_line: startLine, start_side: "RIGHT", body };
}

/** Commentable hunks per changed, non-removed file path (first entry wins for a repeated path). */
export function hunksByChangedPath(changedFiles: readonly ChangedFile[] | null): Map<string, DiffHunk[]> {
  const map = new Map<string, DiffHunk[]>();
  for (const file of changedFiles ?? []) {
    if (map.has(file.path) || file.status === "removed") continue;
    map.set(file.path, commentableLines(file.patch));
  }
  return map;
}

function countsLine(inline: number, inBody: number, dropped: number): string {
  const droppedText = dropped > 0 ? `, ${dropped} dropped by the verifier (duplicates or not confirmed)` : "";
  return `**Findings:** ${inline} inline, ${inBody} in this review body${droppedText}`;
}

/**
 * Builds the one `COMMENT` review for a pull request head commit from a run report: inline comments where GitHub
 * accepts them (at most `MAX_INLINE_COMMENTS`, critical findings first), everything else in the body, the Simulated
 * banner and comment prefix iff `input.simulated`, and the review marker last. Throws `InputError` when `commitId` is
 * not a full commit sha.
 */
export function buildPullRequestReview(
  input: ReviewCommentInput,
  options: BuildPullRequestReviewOptions,
): BuiltPullRequestReview {
  const { commitId } = options;
  if (!COMMIT_SHA.test(commitId)) throw new InputError(INVALID_COMMIT_ID_MESSAGE);

  const hunksByPath = hunksByChangedPath(options.changedFiles);
  const comments: PullRequestReviewComment[] = [];
  const outside: string[] = [];
  const overflow: string[] = [];
  for (const finding of bySeverity(input.findings)) {
    const body = renderFindingComment(finding, input.simulated);
    const placement = inlinePlacement(finding, hunksByPath);
    if (placement === null) {
      outside.push(renderBodyEntry(findingLocation(finding), body));
    } else if (comments.length >= MAX_INLINE_COMMENTS) {
      overflow.push(renderBodyEntry(findingLocation(finding), body));
    } else {
      comments.push(inlineComment(placement, body));
    }
  }

  const droppedCount =
    Number.isSafeInteger(input.droppedCount) && input.droppedCount > 0 ? input.droppedCount : 0;
  const summary = typeof input.summary === "string" ? sanitizeMarkdown(input.summary).trim() : "";
  const sections = [REVIEW_TITLE];
  if (input.simulated) sections.push(SIMULATED_REVIEW_BANNER);
  sections.push(summary === "" ? "No summary was produced." : summary);
  if (typeof input.overallScore === "number" && Number.isFinite(input.overallScore)) {
    sections.push(`**Score:** ${input.overallScore}/10`);
  }
  sections.push(countsLine(comments.length, outside.length + overflow.length, droppedCount));
  if (input.findings.length === 0) sections.push("No findings.");
  if (outside.length > 0) {
    sections.push(
      OUTSIDE_DIFF_HEADING,
      OUTSIDE_DIFF_NOTE,
      ...outside,
    );
  }
  if (overflow.length > 0) {
    sections.push(
      OVERFLOW_HEADING,
      `The limit of ${MAX_INLINE_COMMENTS} inline comments was reached, so these findings are listed here.`,
      ...overflow,
    );
  }
  return {
    payload: {
      commit_id: commitId,
      event: "COMMENT",
      body: finishBody(sections.join("\n\n"), reviewFooter(input), commitId),
      comments,
    },
    inlineCount: comments.length,
    bodyCount: outside.length + overflow.length,
  };
}

/** `path:line`, or `path:start_line-line` for a multi-line comment. */
function commentLocation(comment: PullRequestReviewComment): string {
  const start = comment.start_line !== undefined && comment.start_line < comment.line ? `${comment.start_line}-` : "";
  return `${comment.path}:${start}${comment.line}`;
}

/**
 * The same payload with `comments: []` and every comment appended to the body under `FOLDED_HEADING`, each headed by
 * its `path:line` (used after GitHub rejects an inline comment with 422). The folded section goes before the footer
 * line, the body is re-capped, and the body ends with the review marker for `payload.commit_id` (added when the body
 * had none). The input is not modified.
 */
export function foldCommentsIntoBody(payload: PullRequestReviewPayload): PullRequestReviewPayload {
  if (payload.comments.length === 0) return { ...payload, comments: [] };
  const { content, footer } = splitFooter(withoutMarker(payload.body, payload.commit_id));
  const folded = payload.comments.map((comment) => renderBodyEntry(commentLocation(comment), comment.body));
  const section = [
    FOLDED_HEADING,
    "GitHub did not accept these findings as inline comments, so they are listed here.",
    ...folded,
  ].join("\n\n");
  return {
    ...payload,
    body: finishBody(content === "" ? section : `${content}\n\n${section}`, footer, payload.commit_id),
    comments: [],
  };
}
