/**
 * Secret redaction for everything that leaves a run: stored and shared runs (`sanitizeRecording`), bundled
 * recordings, and BYOK event streams (`createRedactingSink`). Two layers:
 *
 * 1. exact values the server knows: the request's BYOK key and `secretValues(config)` (each trimmed, >= 8 chars,
 *    longest first, so a key that contains another is replaced whole);
 * 2. key-shaped patterns (`SECRET_PATTERNS`), so a credential that appears in reviewed code or a model's output is
 *    not republished through a share link either.
 *
 * Matches become `[REDACTED]`. Over-redaction is accepted; a leaked secret is not.
 */
import { formatIssues, InputError } from "../errors";
import { MAX_TOOL_RESULT_SUMMARY_CHARS, RunEventSchema, truncateText, type RunEvent, type RunEventSink } from "../events";
import { MAX_RECORDING_LABEL_LENGTH, RunRecordingSchema, type RunRecording } from "./recording";

/** What every redacted secret is replaced with. */
export const REDACTED = "[REDACTED]";

/** Exact secret values shorter than this (after trimming) are ignored: too short to replace safely. */
export const MIN_SECRET_LENGTH = 8;

/** Exact secret values to redact. Empty, short and missing (`null`/`undefined`) entries are ignored. */
export type SecretList = readonly (string | null | undefined)[];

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
  // The token only: "Authorization: Bearer [REDACTED]" stays readable.
  { name: "bearer_token", regex: /(?<=\b[Bb]earer\s+)[A-Za-z0-9._~+/=-]{20,}/g },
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

function createRedactor(secrets: SecretList): Redactor {
  const exact = exactSecrets(secrets);
  return (text) => {
    let out = text;
    for (const secret of exact) {
      if (out.includes(secret)) out = out.split(secret).join(REDACTED);
    }
    for (const { regex } of SECRET_PATTERNS) out = out.replace(regex, REDACTED);
    return out;
  };
}

/** Replaces the exact `secrets` (trimmed, >= 8 chars, longest first) and then every `SECRET_PATTERNS` match. */
export function redactText(text: string, secrets: SecretList): string {
  return createRedactor(secrets)(text);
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
export function redactSecrets<T>(value: T, secrets: SecretList): T {
  return redactValue(value, createRedactor(secrets), new WeakMap()) as T;
}

/** Redacts one event and re-applies the length caps a longer `[REDACTED]` could exceed. Not yet validated. */
function redactEvent(event: RunEvent, redact: Redactor): unknown {
  const copy = redactValue(event, redact, new WeakMap()) as RunEvent;
  if (copy.type === "tool_result") copy.summary = truncateText(copy.summary, MAX_TOOL_RESULT_SUMMARY_CHARS);
  return copy;
}

/**
 * Wraps `sink` so each event is redacted and re-validated with `RunEventSchema` before it is forwarded (used for
 * BYOK streams). An event that redaction made invalid is dropped rather than forwarded unredacted or malformed.
 */
export function createRedactingSink(sink: RunEventSink, secrets: SecretList): RunEventSink {
  const redact = createRedactor(secrets);
  return (event) => {
    const result = RunEventSchema.safeParse(redactEvent(event, redact));
    if (result.success) sink(result.data);
  };
}

/**
 * Redacted copy of `recording` (metadata, target and every event), re-validated with `RunRecordingSchema`. Every
 * stored or shared run goes through this. Throws `InputError` (with `issues`) if redaction leaves an invalid run.
 */
export function sanitizeRecording(recording: RunRecording, options: { secrets: SecretList }): RunRecording {
  const redact = createRedactor(options.secrets);
  const copy = redactValue({ ...recording, events: [] }, redact, new WeakMap()) as Record<string, unknown>;
  const label = typeof copy.label === "string" ? truncateText(copy.label, MAX_RECORDING_LABEL_LENGTH) : copy.label;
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
