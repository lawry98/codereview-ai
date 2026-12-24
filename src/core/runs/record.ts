/**
 * Records one review run as a `RunRecording`: the bundled demo recordings (`npm run record`), and later eval
 * transcripts (P3), are made here, so every recording comes from a real `reviewTarget` run through the same agent,
 * tools and limits as the web app. Nothing is fabricated: the recording holds exactly the events the run emitted,
 * redacted by `sanitizeRecording`, and a Mock run stays `simulated: true` (enforced by `RunRecordingSchema`).
 *
 * Server-only (runs the agent and reads the bundled demo catalog). No filesystem access: callers write the result.
 */
import { reviewTarget } from "../agent/review-target";
import type { AgentLimits, ReviewMode } from "../agent/types";
import { type CoreConfig, getConfig, secretValues } from "../config";
import { CoreError, InputError } from "../errors";
import type { RunEvent } from "../events";
import type { LLMProvider } from "../llm/types";
import { createRunRecorder, RECORDING_ID_PATTERN, type RunRecording } from "./recording";
import { sanitizeRecording } from "./sanitize";

export interface RecordRunOptions {
  provider: LLMProvider;
  /** Recording id, also the run id stamped on every event (bundled demo recordings use `demo-<slug>`). */
  id: string;
  /**
   * Defaults to `getConfig()` (process.env). `github.token` authenticates GitHub targets, and every secret value in
   * it (`secretValues`) is redacted from the recording.
   */
  config?: CoreConfig;
  /** Fetch for GitHub API requests (tests pass `createFixtureFetch`). */
  fetch?: typeof fetch;
  /** Overrides of the agent limits (never above the hard caps), e.g. a token cap from a spend guard. */
  limits?: Partial<AgentLimits> | null;
  /**
   * Review mode passed to `reviewTarget` (`undefined`/`null` -> its default, `single-agent`). No sandbox is ever
   * passed: a multi-agent recording runs specialists, merge and verifier only and ends with `done.sandbox: "off"`, so
   * it holds no proof and no `sandbox_result` (P4-plan-10).
   */
  mode?: ReviewMode | null;
}

/**
 * Runs `reviewTarget(input)` with `provider` in `options.mode` (no sandbox), capturing every event, and returns the
 * sanitized recording (`expiresAt: null`; `target` and `label` from the run's outcome; `provider`, `model` and
 * `simulated` equal the `done` event's).
 *
 * Throws `InputError` for an invalid `id` (before anything runs), input or mode, and rethrows the run's error when it
 * ends in an `error` event: a failed run is never recorded.
 */
export async function recordRun(input: unknown, options: RecordRunOptions): Promise<RunRecording> {
  const { provider, id } = options;
  if (!RECORDING_ID_PATTERN.test(id)) {
    throw new InputError("Invalid recording id.", { issues: [`id: must match ${RECORDING_ID_PATTERN}`] });
  }
  const config = options.config ?? getConfig();
  const recorder = createRunRecorder();

  const outcome = await reviewTarget(input, {
    provider,
    emit: recorder.sink,
    runId: id,
    config,
    fetch: options.fetch,
    limits: options.limits,
    mode: options.mode,
  });

  // reviewTarget throws after an `error` event; this guards the contract rather than trusting it.
  const last = recorder.events().at(-1);
  if (last?.type !== "done") {
    throw new CoreError("internal_error", "The run did not finish with a done event; nothing was recorded.");
  }

  const recording = recorder.toRecording({
    id,
    target: outcome.target,
    label: outcome.label,
    // The outcome's provider/model/simulated are the done event's (`model` is the model that served the run, which a
    // live provider may report differently from `provider.model`).
    provider: outcome.provider,
    model: outcome.model,
    simulated: outcome.simulated,
    expiresAt: null,
  });
  return sanitizeRecording(recording, { secrets: secretValues(config) });
}

/** Event fields that differ between two runs of the same deterministic (Mock) review: wall-clock time only. */
const VOLATILE_EVENT_FIELDS = ["ts", "durationMs"] as const;

function stableEvent(event: RunEvent): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...event };
  for (const field of VOLATILE_EVENT_FIELDS) delete copy[field];
  return copy;
}

/**
 * True when `a` and `b` record the same run apart from wall-clock time (`createdAt`, event `ts`, `durationMs`).
 * `npm run record` keeps an existing file when the new Mock run is the same, so re-recording does not churn diffs.
 */
export function isSameRecordedRun(a: RunRecording, b: RunRecording): boolean {
  const stable = (recording: RunRecording): string =>
    JSON.stringify({ ...recording, createdAt: null, events: recording.events.map(stableEvent) });
  return stable(a) === stable(b);
}
