/**
 * Secret redaction for everything that leaves a run: stored and shared runs (`sanitizeRecording`), bundled
 * recordings, and BYOK event streams (`createRedactingSink`). Two layers:
 *
 * 1. exact values the server knows: the request's BYOK key and `secretValues(config)` (each trimmed, >= 8 chars,
 *    longest first, so a key that contains another is replaced whole). They are matched whole only: whoever writes the
 *    text also sees the result, so hiding a part of a server secret would confirm a guess of that part. Core cuts
 *    event texts at their caps before they reach this module, so for the requester's own key only (`cutSecrets`) the
 *    start that a cut left behind is redacted too (see `redactCutSecrets`);
 * 2. key-shaped patterns (`SECRET_PATTERNS`), so a credential that appears in reviewed code or a model's output is
 *    not republished through a share link either.
 *
 * Matches become `[REDACTED]`. Over-redaction is accepted; a leaked secret is not.
 */
import { formatIssues, InputError } from "../errors";
import {
  MAX_SANDBOX_META_CHARS,
  MAX_SANDBOX_OUTPUT_CHARS,
  MAX_SANDBOX_TEST_CODE_CHARS,
  MAX_TOOL_RESULT_SUMMARY_CHARS,
  MAX_VERDICT_REASON_CHARS,
  RunEventSchema,
  truncateText,
  type RunEvent,
  type RunEventSink,
  type RunEventType,
} from "../events";
import { MAX_RECORDING_LABEL_LENGTH, RunRecordingSchema, type RunRecording } from "./recording";

/** What every redacted secret is replaced with. */
export const REDACTED = "[REDACTED]";

/** Exact secret values shorter than this (after trimming) are ignored: too short to replace safely. */
export const MIN_SECRET_LENGTH = 8;

/** `cutSecrets` values at least this long (after trimming) are also redacted when a cut kept only their start. */
export const MIN_CUT_SECRET_LENGTH = 12;

/** Shortest start of such a secret that is redacted at a cut; shorter overlaps are too likely to be accidental. */
export const MIN_CUT_PREFIX_LENGTH = 8;

/** What core's `truncateText` (and the agent's tool-input summaries) put where they cut a text. */
export const TRUNCATION_MARKER = "\u2026";

/** Exact secret values to redact. Empty, short and missing (`null`/`undefined`) entries are ignored. */
export type SecretList = readonly (string | null | undefined)[];

export interface RedactOptions {
  /**
   * Secrets whose start is also redacted where a cut left only that. Only values the requester supplied (their own
   * BYOK key), never a server secret: the output would tell the requester whether they guessed its start.
   */
  cutSecrets?: SecretList;
}

export interface SecretPattern {
  readonly name: string;
  /** Global regex; use it only with `String.prototype.replace`/`replaceAll` (they reset `lastIndex`). */
  readonly regex: RegExp;
}

/** Not preceded by a letter or digit, so identifiers such as `risk-assessment-...` are not mistaken for keys. */
const START = "(?<![A-Za-z0-9])";

/** Key-shaped strings redacted wherever they appear, whether or not the server knows the value. */
export const SECRET_PATTERNS: readonly SecretPattern[] = Object.freeze([
  { name: "anthropic_api_key", regex: new RegExp(`${START}sk-ant-[A-Za-z0-9_-]{16,}`, "g") },
  { name: "openai_api_key", regex: new RegExp(`${START}sk-(?:proj-)?[A-Za-z0-9_-]{20,}`, "g") },
  { name: "github_token", regex: new RegExp(`${START}gh[pousr]_[A-Za-z0-9]{20,}`, "g") },
  { name: "github_fine_grained_pat", regex: new RegExp(`${START}github_pat_[A-Za-z0-9_]{20,}`, "g") },
  { name: "aws_access_key_id", regex: new RegExp(`${START}AKIA[0-9A-Z]{16}`, "g") },
  { name: "slack_token", regex: new RegExp(`${START}xox[abposr]-[A-Za-z0-9-]{10,}`, "g") },
  // The token only: "Authorization: Bearer [REDACTED]" stays readable. Bounded: `\s+` is quadratic on long blanks.
  { name: "bearer_token", regex: /(?<=\b[Bb]earer\s{1,8})[A-Za-z0-9._~+/=-]{20,}/g },
  // A whole PEM private-key block; an unterminated one (cut by truncation) is redacted up to its last base64 line.
  {
    name: "private_key_block",
    regex:
      /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----(?:[\s\S]*?-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----|[A-Za-z0-9+/=\s:,\\-]*)/g,
  },
]);

type Redactor = (text: string) => string;

function exactSecrets(secrets: SecretList): string[] {
  const unique = new Set<string>();
  for (const secret of secrets) {
    if (typeof secret !== "string") continue;
    const trimmed = secret.trim();
    if (trimmed.length >= MIN_SECRET_LENGTH) unique.add(trimmed);
  }
  return [...unique].sort((a, b) => b.length - a.length);
}

/** True when the `length` characters of `text` that end at `end` are the first `length` characters of `secret`. */
function endsWithStartOf(text: string, end: number, secret: string, length: number): boolean {
  const start = end - length;
  for (let i = 0; i < length; i += 1) {
    if (text.charCodeAt(start + i) !== secret.charCodeAt(i)) return false;
  }
  return true;
}

/**
 * Length of the longest start of one of `secrets` (>= `MIN_CUT_PREFIX_LENGTH` characters, at most the whole secret)
 * that ends at `cut` and begins at or after `floor`; 0 when there is none.
 */
function longestCutPrefix(text: string, floor: number, cut: number, secrets: readonly string[]): number {
  let best = 0;
  for (const secret of secrets) {
    const longest = Math.min(secret.length, cut - floor);
    for (let length = longest; length >= MIN_CUT_PREFIX_LENGTH && length > best; length--) {
      if (endsWithStartOf(text, cut, secret, length)) {
        best = length;
        break;
      }
    }
  }
  return best;
}

/**
 * Redacts the start of a secret that a cut left behind. A cut is the end of `text` or a `TRUNCATION_MARKER` (an
 * agent's tool-input summary can hold cut strings inside a cut JSON preview). At each cut, the longest start of a
 * `cuttable` secret that is at least `MIN_CUT_PREFIX_LENGTH` characters long and ends right there becomes
 * `[REDACTED]`; the marker itself stays. Shorter overlaps, and secret starts that no cut follows, are left alone.
 */
function redactCutSecrets(text: string, cuttable: readonly string[]): string {
  const cuts: number[] = [];
  for (let at = text.indexOf(TRUNCATION_MARKER); at !== -1; at = text.indexOf(TRUNCATION_MARKER, at + 1)) cuts.push(at);
  cuts.push(text.length);

  let out = "";
  let copied = 0; // `text` before this index is in `out`
  let floor = 0; // just after the previous cut: a match never spans a marker
  for (const cut of cuts) {
    const length = longestCutPrefix(text, floor, cut, cuttable);
    if (length > 0) {
      out += text.slice(copied, cut - length) + REDACTED;
      copied = cut;
    }
    floor = cut + 1;
  }
  return out + text.slice(copied);
}

function createRedactor(secrets: SecretList, { cutSecrets = [] }: RedactOptions = {}): Redactor {
  const exact = exactSecrets([...secrets, ...cutSecrets]);
  const cuttable = exactSecrets(cutSecrets).filter((secret) => secret.length >= MIN_CUT_SECRET_LENGTH);
  return (text) => {
    // Before the exact pass, so a shorter secret inside a cut start cannot split it into unrecognisable pieces.
    let out = cuttable.length > 0 ? redactCutSecrets(text, cuttable) : text;
    for (const secret of exact) {
      if (out.includes(secret)) out = out.split(secret).join(REDACTED);
    }
    for (const { regex } of SECRET_PATTERNS) out = out.replace(regex, REDACTED);
    return out;
  };
}

/**
 * Replaces the start of an `options.cutSecrets` value (>= 12 chars) that a cut left behind (>= 8 chars, ending the text
 * or followed by `TRUNCATION_MARKER`), then every whole `secrets` and `cutSecrets` value (trimmed, >= 8 chars, longest
 * first) and then every `SECRET_PATTERNS` match.
 */
export function redactText(text: string, secrets: SecretList, options?: RedactOptions): string {
  return createRedactor(secrets, options)(text);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function redactValue(value: unknown, redact: Redactor, seen: WeakMap<object, unknown>): unknown {
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) {
    if (seen.has(value)) return seen.get(value);
    const copy: unknown[] = [];
    seen.set(value, copy);
    for (const item of value) copy.push(redactValue(item, redact, seen));
    return copy;
  }
  if (isPlainObject(value)) {
    if (seen.has(value)) return seen.get(value);
    const copy: Record<string, unknown> = {};
    seen.set(value, copy);
    for (const [key, item] of Object.entries(value)) {
      // defineProperty: a "__proto__" key from parsed JSON stays a plain data property.
      Object.defineProperty(copy, key, {
        value: redactValue(item, redact, seen),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return copy;
  }
  return value;
}

/**
 * Deep copy of `value` with every string value passed through `redactText`. Object keys, numbers, booleans and
 * `null` are kept as they are; `value` is not mutated.
 */
export function redactSecrets<T>(value: T, secrets: SecretList, options?: RedactOptions): T {
  return redactValue(value, createRedactor(secrets, options), new WeakMap()) as T;
}

/**
 * `text` within `max`, the cap of its field, once redaction made it longer (a `[REDACTED]` can be longer than what it
 * replaced, and core had cut the text to that cap). A text that ends with `[REDACTED]`, optionally followed by
 * `TRUNCATION_MARKER`, gives up the characters just before it, so the marker stays whole; any other text is cut at
 * the end by `truncateText`.
 */
function fitCap(text: string, max: number): string {
  const excess = text.length - max;
  if (excess <= 0) return text;
  const tail = text.endsWith(TRUNCATION_MARKER) ? `${REDACTED}${TRUNCATION_MARKER}` : REDACTED;
  const at = text.length - tail.length;
  return text.endsWith(tail) && at >= excess ? text.slice(0, at - excess) + text.slice(at) : truncateText(text, max);
}

/** The capped string fields of each event type (`RunEventSchema`), re-capped after redaction. */
const EVENT_TEXT_CAPS: Partial<Record<RunEventType, Readonly<Record<string, number>>>> = {
  tool_result: { summary: MAX_TOOL_RESULT_SUMMARY_CHARS },
  verdict: { reason: MAX_VERDICT_REASON_CHARS },
  sandbox_result: {
    output: MAX_SANDBOX_OUTPUT_CHARS,
    testCode: MAX_SANDBOX_TEST_CODE_CHARS,
    command: MAX_SANDBOX_META_CHARS,
    testPath: MAX_SANDBOX_META_CHARS,
    error: MAX_SANDBOX_META_CHARS,
  },
};

/** Redacts one event and re-applies the length caps a longer `[REDACTED]` could exceed. Not yet validated. */
function redactEvent(event: RunEvent, redact: Redactor): unknown {
  const copy = redactValue(event, redact, new WeakMap()) as Record<string, unknown>;
  for (const [field, max] of Object.entries(EVENT_TEXT_CAPS[event.type] ?? {})) {
    const value = copy[field];
    if (typeof value === "string") copy[field] = fitCap(value, max);
  }
  return copy;
}

/**
 * Wraps `sink` so each event is redacted and re-validated with `RunEventSchema` before it is forwarded (used for
 * BYOK streams). An event that redaction made invalid is dropped rather than forwarded unredacted or malformed.
 */
export function createRedactingSink(sink: RunEventSink, secrets: SecretList, options?: RedactOptions): RunEventSink {
  const redact = createRedactor(secrets, options);
  return (event) => {
    const result = RunEventSchema.safeParse(redactEvent(event, redact));
    if (result.success) sink(result.data);
  };
}

/**
 * Redacted copy of `recording` (metadata, target and every event), re-validated with `RunRecordingSchema`. Every
 * stored or shared run goes through this. Throws `InputError` (with `issues`) if redaction leaves an invalid run.
 */
export function sanitizeRecording(
  recording: RunRecording,
  options: { secrets: SecretList } & RedactOptions,
): RunRecording {
  const redact = createRedactor(options.secrets, options);
  const copy = redactValue({ ...recording, events: [] }, redact, new WeakMap()) as Record<string, unknown>;
  const label = typeof copy.label === "string" ? fitCap(copy.label, MAX_RECORDING_LABEL_LENGTH) : copy.label;
  const result = RunRecordingSchema.safeParse({
    ...copy,
    label,
    events: recording.events.map((event) => redactEvent(event, redact)),
  });
  if (!result.success) {
    throw new InputError("The run could not be sanitized.", { issues: formatIssues(result.error.issues) });
  }
  return result.data;
}
