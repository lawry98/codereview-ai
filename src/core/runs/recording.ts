/**
 * The one format for a recorded or shared run: metadata plus the run's validated `RunEvent` stream. Bundled demo
 * recordings, share links (`run:<id>`), replays, evals (P3) and the demo GIF (P6) all read and write this shape.
 *
 * SDK-free (zod, the event schemas, `PROVIDER_IDS`, the source types and the reviewed source only), so client components
 * may import it directly (`@/core/runs/recording`). Recordings that are stored or shared must first pass through
 * `sanitizeRecording` (src/core/runs/sanitize.ts).
 */
import { z } from "zod";

import { PROVIDER_IDS } from "../config";
import { formatIssues, InputError } from "../errors";
import { isTerminalEvent, RunEventSchema, type RunEvent, type RunEventSink } from "../events";
import type { ProviderId } from "../llm/types";
import { jsonByteLength, ReviewedSourceSchema, type ReviewedSource } from "../source/reviewed";
import { ReviewTargetSchema, type ReviewTarget } from "../source/types";

export const RUN_RECORDING_VERSION = 1;

/** Most events a recording may hold. */
export const MAX_RECORDING_EVENTS = 2000;

/** Largest recording, in UTF-8 bytes of its JSON (see `recordingByteLength`). Share links refuse bigger runs. */
export const MAX_RECORDING_BYTES = 512 * 1024;

/** Recording ids: share ids (22 base64url chars) and bundled ids (`demo-<slug>`). */
export const RECORDING_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export const MAX_RECORDING_LABEL_LENGTH = 200;
export const MAX_RECORDING_MODEL_LENGTH = 200;

const RECORDING_FIELDS_FROM_DONE = ["simulated", "provider", "model"] as const;

/**
 * A recorded run. The event stream must be one complete run: a single `runId`, `seq` exactly 0..n-1 in order, and
 * exactly one terminal event (`done` or `error`) which is last. When the run ended with `done`, the recording's
 * `simulated`, `provider` and `model` equal that event's, so a Mock run can never be labelled as a real one.
 */
export const RunRecordingSchema = z
  .object({
    v: z.literal(RUN_RECORDING_VERSION),
    id: z.string().regex(RECORDING_ID_PATTERN),
    /** ISO 8601 UTC timestamp. */
    createdAt: z.iso.datetime(),
    /** When a shared run expires; `null` for bundled recordings. */
    expiresAt: z.iso.datetime().nullable(),
    /** What was reviewed; `null` for runs without a target (snippet reviews). */
    target: ReviewTargetSchema.nullable(),
    label: z.string().min(1).max(MAX_RECORDING_LABEL_LENGTH),
    provider: z.enum(PROVIDER_IDS),
    model: z.string().min(1).max(MAX_RECORDING_MODEL_LENGTH),
    /** True for Mock runs: every surface labels them "Simulated". */
    simulated: z.boolean(),
    events: z.array(RunEventSchema).min(1).max(MAX_RECORDING_EVENTS),
    /**
     * The commit and the diff the review looked at. Only for public GitHub targets: absent for every other run and for
     * runs saved before it existed. No default, so those stay byte for byte what they were.
     */
    source: ReviewedSourceSchema.optional(),
  })
  .superRefine((recording, ctx) => {
    const { events } = recording;
    if (events.length === 0) return;
    const runId = events[0].runId;

    const mixed = events.findIndex((event) => event.runId !== runId);
    if (mixed !== -1) {
      ctx.addIssue({
        code: "custom",
        path: ["events", mixed, "runId"],
        message: "Every event must belong to the same run",
      });
    }

    const outOfOrder = events.findIndex((event, index) => event.seq !== index);
    if (outOfOrder !== -1) {
      ctx.addIssue({
        code: "custom",
        path: ["events", outOfOrder, "seq"],
        message: `Expected seq ${outOfOrder} (events must be numbered 0..n-1 in order)`,
      });
    }

    const terminals = events.flatMap((event, index) => (isTerminalEvent(event) ? [index] : []));
    if (terminals.length === 0) {
      ctx.addIssue({ code: "custom", path: ["events"], message: "The run has no terminal (done or error) event" });
    } else if (terminals.length > 1) {
      ctx.addIssue({
        code: "custom",
        path: ["events", terminals[1]],
        message: "The run has more than one terminal (done or error) event",
      });
    } else if (terminals[0] !== events.length - 1) {
      ctx.addIssue({
        code: "custom",
        path: ["events", terminals[0]],
        message: "The terminal (done or error) event must be the last event",
      });
    }

    const done = events.find((event) => event.type === "done");
    if (done) {
      for (const field of RECORDING_FIELDS_FROM_DONE) {
        if (recording[field] !== done[field]) {
          ctx.addIssue({ code: "custom", path: [field], message: `Must equal the done event's ${field}` });
        }
      }
    }
  });

export type RunRecording = z.infer<typeof RunRecordingSchema>;

/** Validates an untrusted value (a stored run, a bundled JSON file); `null` when it is not a valid recording. */
export function parseRecording(value: unknown): RunRecording | null {
  const result = RunRecordingSchema.safeParse(value);
  return result.success ? result.data : null;
}

/** Size of the recording as UTF-8 JSON, the form it is stored and served in. Compare with `MAX_RECORDING_BYTES`. */
export function recordingByteLength(recording: RunRecording): number {
  return jsonByteLength(recording);
}

/** Metadata `RunRecorder.toRecording` adds to the captured events. */
export interface RunRecordingMeta {
  id: string;
  target: ReviewTarget | null;
  label: string;
  provider: ProviderId;
  model: string;
  simulated: boolean;
  /** Defaults to the first event's `ts` (when the run started). */
  createdAt?: string;
  /** Defaults to `null` (no expiry). */
  expiresAt?: string | null;
  /** The reviewed commit and diff of a public GitHub target. Null and undefined leave it out of the recording. */
  source?: ReviewedSource | null;
}

export interface RunRecorder {
  /** Captures every event of one run. Never throws. */
  readonly sink: RunEventSink;
  /** The events captured so far (a copy). */
  events(): RunEvent[];
  /**
   * Builds and validates the recording. Throws `InputError` (with `issues`) when the captured events are not a
   * complete, consistent run or the metadata is invalid.
   */
  toRecording(meta: RunRecordingMeta): RunRecording;
}

/**
 * Captures a run's events for a `RunRecording`. Pass `sink` as a run's `emit` (or tee it with the live stream), then
 * call `toRecording` once the run has settled. At most `MAX_RECORDING_EVENTS + 1` events are kept, so a runaway run
 * cannot grow memory without bound (and still fails validation).
 */
export function createRunRecorder(): RunRecorder {
  const captured: RunEvent[] = [];
  return {
    sink(event) {
      if (captured.length <= MAX_RECORDING_EVENTS) captured.push(event);
    },
    events() {
      return [...captured];
    },
    toRecording(meta) {
      const result = RunRecordingSchema.safeParse({
        v: RUN_RECORDING_VERSION,
        id: meta.id,
        createdAt: meta.createdAt ?? captured[0]?.ts ?? new Date().toISOString(),
        expiresAt: meta.expiresAt ?? null,
        target: meta.target,
        label: meta.label,
        provider: meta.provider,
        model: meta.model,
        simulated: meta.simulated,
        events: [...captured],
        ...(meta.source ? { source: meta.source } : {}),
      });
      if (!result.success) {
        throw new InputError("The run is not a complete, consistent event stream.", {
          issues: formatIssues(result.error.issues),
        });
      }
      return result.data;
    },
  };
}
