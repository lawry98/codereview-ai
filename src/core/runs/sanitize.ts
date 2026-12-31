/**
 * Secret redaction for everything that leaves a run: stored and shared runs (`sanitizeRecording`), bundled
 * recordings, and BYOK event streams (`createRedactingSink`). What counts as a secret, and how one text is redacted, is
 * in `redact.ts`; diffs, which must keep their lines, have `redact-patch.ts`.
 */
import { formatIssues, InputError } from "../errors";
import {
  MAX_SANDBOX_META_CHARS,
  MAX_SANDBOX_OUTPUT_CHARS,
  MAX_SANDBOX_TEST_CODE_CHARS,
  MAX_TOOL_RESULT_SUMMARY_CHARS,
  MAX_VERDICT_REASON_CHARS,
  RunEventSchema,
  type RunEvent,
  type RunEventSink,
  type RunEventType,
} from "../events";
import { MAX_FINDING_TITLE_CHARS } from "../review/title";
import { MAX_RECORDING_LABEL_LENGTH, RunRecordingSchema, type RunRecording } from "./recording";
import {
  createRedactor,
  fitCap,
  MIN_CUT_PREFIX_LENGTH,
  MIN_CUT_SECRET_LENGTH,
  MIN_SECRET_LENGTH,
  REDACTED,
  redactText,
  SECRET_PATTERNS,
  TRUNCATION_MARKER,
  type RedactOptions,
  type Redactor,
  type SecretList,
  type SecretPattern,
} from "./redact";
import { redactReviewedSource } from "./redact-patch";

export {
  MIN_CUT_PREFIX_LENGTH,
  MIN_CUT_SECRET_LENGTH,
  MIN_SECRET_LENGTH,
  REDACTED,
  redactText,
  SECRET_PATTERNS,
  TRUNCATION_MARKER,
  type RedactOptions,
  type SecretList,
  type SecretPattern,
};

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

/** The redaction of one run. */
interface EventRedactors {
  /** Texts of the run: may use `cutSecrets`. */
  text: Redactor;
  /** Names the requester or the pull request chose (paths, labels, refs): whole secrets only. */
  name: Redactor;
}

function eventRedactors(secrets: SecretList, options: RedactOptions = {}): EventRedactors {
  // Whole `cutSecrets` are secrets in a name as well.
  return { text: createRedactor(secrets, options), name: createRedactor([...secrets, ...(options.cutSecrets ?? [])]) };
}

/** Redacts one event and re-applies the length caps a longer `[REDACTED]` could exceed. Not yet validated. */
function redactEvent(event: RunEvent, redact: EventRedactors): unknown {
  const copy = redactValue(event, redact.text, new WeakMap()) as Record<string, unknown>;
  for (const [field, max] of Object.entries(EVENT_TEXT_CAPS[event.type] ?? {})) {
    const value = copy[field];
    if (typeof value === "string") copy[field] = fitCap(value, max);
  }
  if (event.type === "step_started") copy.label = redact.name(event.label);
  if (event.type === "finding") {
    const { file, title } = event.finding;
    copy.finding = {
      ...(copy.finding as object),
      file: file === null ? null : redact.name(file),
      // Written by the model and already cut, so it can end in the start of a key like the other texts.
      ...(title === undefined ? {} : { title: fitCap(redact.text(title), MAX_FINDING_TITLE_CHARS) }),
    };
  }
  return copy;
}

/**
 * Wraps `sink` so each event is redacted and re-validated with `RunEventSchema` before it is forwarded (used for
 * BYOK streams, with the visitor's key as `cutSecrets`). An event that redaction made invalid is dropped rather than
 * forwarded unredacted or malformed.
 */
export function createRedactingSink(sink: RunEventSink, secrets: SecretList, options?: RedactOptions): RunEventSink {
  const redact = eventRedactors(secrets, options);
  return (event) => {
    const result = RunEventSchema.safeParse(redactEvent(event, redact));
    if (result.success) sink(result.data);
  };
}

export interface SanitizeRecordingOptions extends RedactOptions {
  secrets: SecretList;
}

/**
 * Redacted copy of `recording` (metadata, target, every event and the reviewed source), re-validated with
 * `RunRecordingSchema`. Every stored or shared run goes through this. `cutSecrets` apply to the texts of the events only.
 * Throws `InputError` (with `issues`) if redaction leaves an invalid run.
 */
export function sanitizeRecording(recording: RunRecording, options: SanitizeRecordingOptions): RunRecording {
  const redact = eventRedactors(options.secrets, options);
  // Whole matches for everything but the texts of the events.
  const secrets = [...options.secrets, ...(options.cutSecrets ?? [])];
  const { events, source, ...meta } = recording;
  const result = RunRecordingSchema.safeParse({
    ...redactSecrets(meta, secrets),
    label: fitCap(redact.name(meta.label), MAX_RECORDING_LABEL_LENGTH),
    events: events.map((event) => redactEvent(event, redact)),
    // Its patches must keep their lines, so it has a redaction of its own.
    ...(source === undefined ? {} : { source: redactReviewedSource(source, secrets) }),
  });
  if (!result.success) {
    throw new InputError("The run could not be sanitized.", { issues: formatIssues(result.error.issues) });
  }
  return result.data;
}
