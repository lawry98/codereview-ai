/**
 * Secret redaction for diffs. `redactText` may join lines (a private key becomes one `[REDACTED]`), which would shift every
 * line number below it, so a patch is redacted line by line here: same number of lines, same `+`, `-` or space in front of
 * each, and applying it again changes nothing. What counts as a secret is the same as in `redact.ts`.
 *
 * A private key spans lines, so it needs a look at the lines around it. A hunk can show only a part of one: its start, its
 * end or a piece from the middle.
 */
import { MIN_REDACTED_SECRET_LENGTH } from "../config";
import { MAX_SOURCE_PATH_LENGTH } from "../source/paths";
import {
  fitPatches,
  MAX_REVIEWED_PATCH_CHARS,
  MAX_REVIEWED_TITLE_CHARS,
  omitPatch,
  type ReviewedFile,
  type ReviewedSource,
} from "../source/reviewed";
import { createRedactor, fitCap, REDACTED, type Redactor, type SecretList } from "./redact";

/** The first or last line of a private key. */
const KEY_MARK = /-----(BEGIN|END) (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g;
/** Shortest run of base64 taken for a full line of a key; tools wrap keys at 64 characters or more. */
const KEY_RUN = /[A-Za-z0-9+/=]{40,}/;
const BASE64 = /^[A-Za-z0-9+/=]+$/;
const HEX = /^[0-9a-f]+$/i;
/** `Proc-Type: 4,ENCRYPTED` and the like, between the first line of a key and its base64. */
const KEY_HEADER = /^[A-Za-z-]+: /;

/** Quotes, separators, comment and list marks that code puts around a line of a key. */
const AROUND = new Set(" \t\r\"'`+,;\\#*/>|-(){}[]");

/** Shorter single lines of a longer secret are left alone, like configured secrets of that length. */
const MIN_SECRET_LINE_LENGTH = MIN_REDACTED_SECRET_LENGTH;

const HUNK_POSITION = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/;

interface SideLine {
  /** Its index in the patch. */
  index: number;
  text: string;
  /** A key starts here and does not end on the same line. One that does is a match of `redactText`. */
  begins: boolean;
  /** A key ends here that did not start on the same line. */
  ends: boolean;
}

/** `patch` without secrets and with all its lines in place. Null when that is not possible: drop the patch then. */
export function redactPatch(patch: string, secrets: SecretList): string | null {
  return createPatchRedactor(secrets)(patch);
}

/**
 * `source` without secrets, to run before it is sent and again before it is stored. A patch that cannot be redacted, or no
 * longer fits, is omitted with the reason; `headSha` stays. Paths are redacted like the findings' own, so the two still
 * match. There is no option for cut secrets: titles, paths and patches are written by whoever opened the pull request.
 */
export function redactReviewedSource(source: ReviewedSource, secrets: SecretList): ReviewedSource {
  const redact = createRedactor(secrets);
  const redactLines = createPatchRedactor(secrets);
  const redactFile = (file: ReviewedFile): ReviewedFile => {
    const named = {
      ...file,
      path: redact(file.path),
      previousPath: file.previousPath === null ? null : redact(file.previousPath),
    };
    if (file.patch === null) return named;
    const patch = redactLines(file.patch);
    if (patch === null) return omitPatch(named, "redacted");
    return patch.length > MAX_REVIEWED_PATCH_CHARS ? omitPatch(named, "budget") : { ...named, patch };
  };
  const files = source.files.map(redactFile).filter(hasValidPaths);
  return {
    ...source,
    title: source.title === null ? null : fitCap(redact(source.title), MAX_REVIEWED_TITLE_CHARS),
    files: fitPatches(files),
    moreFiles: source.moreFiles || files.length < source.files.length,
  };
}

/** `[REDACTED]` can be longer than what it replaced. */
function hasValidPaths({ path, previousPath }: ReviewedFile): boolean {
  return Math.max(path.length, previousPath?.length ?? 0) <= MAX_SOURCE_PATH_LENGTH;
}

function createPatchRedactor(secrets: SecretList): (patch: string) => string | null {
  const redact = createRedactor(withSingleLines(secrets));
  return (patch) => {
    const lines = patch.split("\n");
    const inKey = keyLines(lines);
    const redacted = lines.map((line, index) => {
      if (line === "") return line;
      if (isHunkHeader(line)) return redactHunkHeader(line, redact);
      return line[0] + (inKey.has(index) ? REDACTED : redact(line.slice(1)));
    });
    const intact = redacted.every((line, index) => line[0] === lines[index][0] && !line.includes("\n"));
    return intact ? redacted.join("\n") : null;
  };
}

/**
 * A secret of several lines (an App's private key, also with its line breaks written as `\n`) never stands in one line of
 * a patch, so its single lines count too. Its first and last line are the same in every key and give nothing away. No
 * `cutSecrets` here, ever: each line of a patch has an end, so one pull request could try thousands of guesses.
 */
function withSingleLines(secrets: SecretList): SecretList {
  return secrets.flatMap((secret) => {
    const lines = (secret ?? "").split(/\r?\n|\\r|\\n/).map((line) => line.trim());
    if (lines.length === 1) return [secret];
    return [secret, ...lines.filter((line) => line.length >= MIN_SECRET_LINE_LENGTH && keyMarks(line).length === 0)];
  });
}

function isHunkHeader(line: string): boolean {
  return line.startsWith("@@");
}

/** Git repeats an earlier line of the file after the position, and that can be a line of a key. */
function redactHunkHeader(line: string, redact: Redactor): string {
  const { position, context } = readHunkHeader(line);
  return position + (isKeyLine(context) ? ` ${REDACTED}` : redact(context));
}

function readHunkHeader(line: string): { position: string; context: string } {
  const position = HUNK_POSITION.exec(line)?.[0] ?? "";
  return { position, context: line.slice(position.length) };
}

/** Indexes of the lines that belong to a private key. */
function keyLines(lines: readonly string[]): Set<number> {
  const found = new Set<number>();
  // Each side of a hunk is a text of its own: `+` and context lines are the new file, `-` and context lines the old one.
  for (const side of ["+", "-"]) {
    let hunk: SideLine[] = [];
    let afterKeyLine = false;
    lines.forEach((line, index) => {
      if (isHunkHeader(line)) {
        markKeys(hunk, afterKeyLine, found);
        hunk = [];
        afterKeyLine = isKeyLine(readHunkHeader(line).context);
      } else if (line[0] === side || line[0] === " ") {
        hunk.push(readLine(line.slice(1), index));
      }
    });
    markKeys(hunk, afterKeyLine, found);
  }
  return found;
}

function readLine(text: string, index: number): SideLine {
  const marks = keyMarks(text);
  return { index, text, begins: marks.at(-1) === "BEGIN", ends: marks[0] === "END" };
}

function keyMarks(text: string): string[] {
  return [...text.matchAll(KEY_MARK)].map(([, mark]) => mark);
}

/** `afterKeyLine`: the line of the file that git put into the hunk header belongs to a key. */
function markKeys(hunk: readonly SideLine[], afterKeyLine: boolean, found: Set<number>): void {
  const mark = (first: number, last: number) => {
    for (const { index } of hunk.slice(first, last + 1)) found.add(index);
  };
  let anyMark = false;
  hunk.forEach((line, at) => {
    if (line.begins) mark(at, keyEnd(hunk, at));
    if (line.ends) mark(keyStart(hunk, at), at);
    anyMark ||= line.begins || line.ends;
  });
  if (!anyMark && isMiddleOfKey(hunk, afterKeyLine)) mark(0, hunk.length - 1);
}

/** Last line of the key that begins at `at`; `at - 1` when the line only mentions the start of a key. */
function keyEnd(hunk: readonly SideLine[], at: number): number {
  const next = hunk.findIndex((line, index) => index > at && (line.begins || line.ends));
  if (next !== -1 && hunk[next].ends) {
    const inner = hunk.slice(at + 1, next).map(({ text }) => text);
    const isKey = inner.some(holdsKeyRun) || (inner.some(isBase64) && inner.every(isKeyText));
    return isKey ? next : at - 1;
  }
  // The end is not in this hunk: the key goes on as long as its lines look like one.
  const stop = next === -1 ? hunk.length : next;
  let last = at;
  for (let index = at + 1; index < stop && looksLikeKey(hunk[index].text); index += 1) {
    if (holdsKeyRun(hunk[index].text)) last = index;
  }
  if (last === at) return at - 1;
  return last + 1 < stop && isBase64(hunk[last + 1].text) ? last + 1 : last;
}

/** First line of the key that ends at `at`; `at + 1` when the line only mentions the end of a key. */
function keyStart(hunk: readonly SideLine[], at: number): number {
  let first = holdsKeyRun(hunk[at].text) ? at : at + 1;
  let index = at - 1;
  for (; index >= 0 && !hunk[index].begins && looksLikeKey(hunk[index].text); index -= 1) {
    if (holdsKeyRun(hunk[index].text)) first = index;
  }
  const fromTheTop = index < 0 && hunk.slice(0, at).some(({ text }) => isBase64(text));
  return fromTheTop ? 0 : first;
}

/**
 * Nothing but full lines of base64, and enough of them: git shows three lines around a change. Lists of hashes are not
 * keys.
 */
function isMiddleOfKey(hunk: readonly SideLine[], afterKeyLine: boolean): boolean {
  if (hunk.length < (afterKeyLine ? 1 : 3)) return false;
  return hunk.every(({ text }) => isKeyLine(text)) && !hunk.every(({ text }) => HEX.test(bare(text)));
}

function holdsKeyRun(text: string): boolean {
  return KEY_RUN.test(text);
}

function isBase64(text: string): boolean {
  return BASE64.test(bare(text));
}

function isKeyLine(text: string): boolean {
  return isBase64(text) && holdsKeyRun(text);
}

/** Could stand inside a key: base64 of any length, a header, or nothing. */
function isKeyText(text: string): boolean {
  const inside = bare(text);
  return inside === "" || BASE64.test(inside) || KEY_HEADER.test(inside);
}

function looksLikeKey(text: string): boolean {
  return isKeyText(text) || holdsKeyRun(text);
}

/**
 * The text without what code puts around it. By hand, because the two overlap (`+` and `/` are base64 as well): a regular
 * expression for it takes minutes on a long line made for that.
 */
function bare(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && AROUND.has(text[start])) start += 1;
  while (end > start) {
    if (AROUND.has(text[end - 1])) end -= 1;
    // A line break written out: `"MIIE...\n" +`.
    else if (end - start > 1 && text[end - 2] === "\\" && /[nr]/.test(text[end - 1])) end -= 2;
    else break;
  }
  return text.slice(start, end);
}
