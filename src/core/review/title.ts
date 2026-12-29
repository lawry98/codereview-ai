/**
 * Titles: the length cap of a finding's title, the one way a title is cleaned up, and the one rule for which text stands
 * for a finding in a list. Titles come from a model that read untrusted code, or from the author of a pull request, so they
 * are plain text everywhere.
 *
 * No imports at runtime (not even zod), so any client component may import it directly (`@/core/review/title`).
 */
import type { Finding } from "./schema";

/** Longest title kept, in UTF-16 units (the `…` of a cut title included). */
export const MAX_FINDING_TITLE_CHARS = 80;

// C0 and C1 control characters, DEL, and the bidirectional controls that can reorder the text around a title.
const UNSAFE_TEXT = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;

/** Markdown heading, bullet and rule marks. Only before a space, so `--force`, `*args` and `-1` keep theirs. */
const LEADING_MARKS = /^(?:[#*-]+ )+/;

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/** `text` as one line of at most `maxChars`: unsafe characters become spaces, and what is too long ends with `…`. */
export function shortLine(text: string, maxChars: number): string {
  return cut(oneLine(text), maxChars);
}

/** One line of plain text of at most `MAX_FINDING_TITLE_CHARS`, or undefined when nothing usable is left. */
export function normaliseTitle(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  let text = oneLine(raw).replace(LEADING_MARKS, "");
  // The period can stand inside or outside the marks, and the marks in either order.
  for (const mark of ["**", '"', "**"]) text = withoutPeriod(unwrap(withoutPeriod(text), mark));
  return LETTER_OR_DIGIT.test(text) ? cut(text, MAX_FINDING_TITLE_CHARS) : undefined;
}

/** The text that stands for a finding in lists, closed notes and activity rows: its title, or its issue without one. */
export function findingHeadline(finding: Pick<Finding, "title" | "issue">): string {
  return finding.title ?? finding.issue;
}

function oneLine(text: string): string {
  return text.replace(UNSAFE_TEXT, " ").replace(/\s+/g, " ").trim();
}

/** Without one final period. An ellipsis written as periods stays whole. */
function withoutPeriod(text: string): string {
  return text.endsWith(".") && !text.endsWith("..") ? text.slice(0, -1).trimEnd() : text;
}

/** Without a pair of `mark` around the whole text. `"a" is not "b"` begins and ends with one, but is not wrapped. */
function unwrap(text: string, mark: string): string {
  if (text.length <= mark.length * 2 || !text.startsWith(mark) || !text.endsWith(mark)) return text;
  const inner = text.slice(mark.length, -mark.length);
  return inner.includes(mark) ? text : inner.trim();
}

/** Cuts at a space where one is near enough, else inside the word, and never between the halves of a surrogate pair. */
function cut(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const room = maxChars - 1;
  const space = text.lastIndexOf(" ", room);
  let end = space >= room / 2 ? space : room;
  if (/[\ud800-\udbff]/.test(text[end - 1]) && /[\udc00-\udfff]/.test(text[end])) end -= 1;
  return `${text.slice(0, end).trimEnd()}\u2026`;
}
