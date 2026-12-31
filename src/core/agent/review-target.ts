/**
 * The engine entry points for agent reviews. `reviewTarget` reviews a GitHub pull request or repository, or a bundled
 * demo example: `{ url } | { demo }` -> target (`parseReviewTargetInput`) -> source (`createSourceForTarget`) ->
 * `reviewSource`. `reviewSource` runs one review of a `CodeSource` the caller built itself (the CLI's local directory,
 * the GitHub App's cached pull-request source) in the chosen review mode (`single-agent`, the default:
 * `runAgentReview`; `multi-agent`: `runMultiAgentReview`, P4-plan-01). The web routes, the CLI, the MCP server and the
 * GitHub App call `reviewTarget` or `reviewSource` (or `parseReviewTargetInput` / `parseReviewMode` to validate a body
 * first) and render the run with `buildRunReport`; none of them parses URLs, builds GitHub clients or drives the agents
 * itself. A local path is never a `ReviewTarget` (P5-plan-01): only a surface that built a local source itself can
 * review one, through `reviewSource`.
 *
 * Event contract: invalid input (bad body, URL that `parseGitHubUrl` rejects, unknown demo example, invalid mode,
 * invalid configuration) emits only one `error` event, like `reviewCode`, before any source is built or touched;
 * otherwise the stream is the chosen run's (source step -> agent steps [-> merge -> verify -> sandbox proofs] ->
 * exactly one `done` or `error`). Errors are always rethrown after their event is emitted.
 *
 * The sandbox is injected (`options.sandbox`, from `resolveSandbox` on the server): core never detects one here, and
 * it is used only in `multi-agent` mode.
 */
import { z } from "zod";

import { type CoreConfig, getConfig } from "../config";
import { formatIssues, InputError, toErrorInfo } from "../errors";
import { isDemoSlug } from "../demo/catalog";
import { UNKNOWN_DEMO_MESSAGE } from "../demo/source";
import { createRunEmitter, REVIEW_MODES, type ReviewMode, type RunEventSink } from "../events";
import { formatTargetLabel, MAX_GITHUB_URL_LENGTH, parseGitHubUrl } from "../github/url";
import type { LLMProvider } from "../llm/types";
import { observeReviewedSource, type ReviewedSource } from "../source/reviewed";
import { createSourceForTarget } from "../source/resolve";
import type { SandboxProvider } from "../sandbox/types";
import { type CodeSource, DemoTargetSchema, type ReviewTarget } from "../source/types";
import { type MultiAgentOutcome, runMultiAgentReview } from "./multi-agent";
import { type AgentClock, runAgentReview } from "./run-agent";
import { type AgentLimits, type AgentOutcome, resolveAgentLimits } from "./types";

const URL_REQUIRED_MESSAGE = "Enter a GitHub pull request or repository URL.";
const DEMO_REQUIRED_MESSAGE = "Choose a demo example.";
const BOTH_TARGETS_MESSAGE = "Send either a GitHub URL or a demo example, not both.";

/** The review mode when none is given (P4-plan-01: single-agent by default, multi-agent is opt-in). */
export const DEFAULT_REVIEW_MODE: ReviewMode = "single-agent";

/** `InputError` message for a mode that is not one of `REVIEW_MODES` (the rejected value is never echoed). */
export const INVALID_REVIEW_MODE_MESSAGE = `Choose a review mode: ${REVIEW_MODES.join(" or ")}.`;

/**
 * Body accepted by `reviewTarget` (and `POST /api/review`): exactly one of `url` (checked by `parseGitHubUrl`) or
 * `demo` (a demo example slug, checked against the catalog by `parseReviewTargetInput`). Both -> "Send either a GitHub
 * URL or a demo example, not both."; neither -> the URL message. Other keys are ignored (stripped).
 */
export const ReviewTargetInputSchema = z
  .object(
    {
      url: z
        .string({ error: URL_REQUIRED_MESSAGE })
        .trim()
        .min(1, { error: URL_REQUIRED_MESSAGE })
        .max(MAX_GITHUB_URL_LENGTH, { error: `The URL is too long (at most ${MAX_GITHUB_URL_LENGTH} characters).` })
        .optional(),
      demo: z.string({ error: DEMO_REQUIRED_MESSAGE }).trim().min(1, { error: DEMO_REQUIRED_MESSAGE }).optional(),
    },
    { error: URL_REQUIRED_MESSAGE },
  )
  .check((ctx) => {
    const { url, demo } = ctx.value;
    if (url !== undefined && demo !== undefined) {
      ctx.issues.push({ code: "custom", message: BOTH_TARGETS_MESSAGE, input: ctx.value });
    } else if (url === undefined && demo === undefined) {
      ctx.issues.push({ code: "custom", message: URL_REQUIRED_MESSAGE, path: ["url"], input: ctx.value });
    }
  })
  .transform(({ url, demo }): { url: string } | { demo: string } =>
    url !== undefined ? { url } : { demo: demo ?? "" },
  );

export type ReviewTargetInput = z.infer<typeof ReviewTargetInputSchema>;

/**
 * Turns an untrusted `{ url } | { demo }` body into a validated `ReviewTarget`: the URL through `parseGitHubUrl`, the
 * slug through `DemoTargetSchema` and the bundled catalog. Throws `InputError` (with `issues`) for anything invalid,
 * including an unknown demo example. Pure apart from reading the bundled catalog: no config, network or provider.
 */
export function parseReviewTargetInput(input: unknown): ReviewTarget {
  const parsed = ReviewTargetInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new InputError(parsed.error.issues[0]?.message ?? URL_REQUIRED_MESSAGE, {
      issues: formatIssues(parsed.error.issues),
    });
  }
  if ("url" in parsed.data) return parseGitHubUrl(parsed.data.url);

  const demo = DemoTargetSchema.safeParse({ kind: "demo", slug: parsed.data.demo });
  if (!demo.success) {
    // Issue messages are fixed strings: the rejected slug is never echoed back.
    const issues = demo.error.issues.map((issue) => ({ ...issue, path: ["demo"] }));
    throw new InputError(issues[0]?.message ?? DEMO_REQUIRED_MESSAGE, { issues: formatIssues(issues) });
  }
  if (!isDemoSlug(demo.data.slug)) {
    throw new InputError(UNKNOWN_DEMO_MESSAGE, { issues: [`demo: ${UNKNOWN_DEMO_MESSAGE}`] });
  }
  return demo.data;
}

/**
 * Validates an untrusted review mode: `undefined`/`null` -> `DEFAULT_REVIEW_MODE` (`single-agent`); one of
 * `REVIEW_MODES` -> itself; anything else -> `InputError` (`INVALID_REVIEW_MODE_MESSAGE`, issue `mode: ...`). Pure.
 */
export function parseReviewMode(mode: unknown): ReviewMode {
  if (mode === undefined || mode === null) return DEFAULT_REVIEW_MODE;
  const valid = REVIEW_MODES.find((candidate) => candidate === mode);
  if (valid === undefined) {
    throw new InputError(INVALID_REVIEW_MODE_MESSAGE, { issues: [`mode: ${INVALID_REVIEW_MODE_MESSAGE}`] });
  }
  return valid;
}

export interface ReviewTargetOptions {
  provider: LLMProvider;
  /**
   * `single-agent` (default; also for `null`) or `multi-agent` (parallel specialists, merge, verifier and, with a
   * `sandbox`, sandbox proofs). Validated at run time like the input: anything else ends the run with an `InputError`
   * before any source is built.
   */
  mode?: ReviewMode | null;
  /**
   * The sandbox for multi-agent proofs, injected by the caller (`resolveSandbox`); `null`/absent: no proofs and
   * `done.sandbox: "off"`. Ignored in single-agent mode.
   */
  sandbox?: SandboxProvider | null;
  /** Receives the run's events in order. Errors thrown by the sink are ignored so they cannot break a run. */
  emit?: RunEventSink;
  signal?: AbortSignal;
  /** Run id stamped on events; defaults to a random UUID. */
  runId?: string;
  /** Overrides of `DEFAULT_AGENT_LIMITS` (never above the hard caps); `maxFileBytes` also bounds source reads. */
  limits?: Partial<AgentLimits> | null;
  /** Only `github.token` is read. Defaults to `getConfig()` (process.env), read only after the input is valid. */
  config?: Pick<CoreConfig, "github">;
  /** Fetch for GitHub API requests (tests pass `createFixtureFetch`). Defaults to a late-bound `globalThis.fetch`. */
  fetch?: typeof fetch;
  /** Clock for the wall-time limit and `durationMs`; defaults to `performance.now()`. */
  now?: AgentClock;
  /**
   * Refuse GitHub repositories that are not public, as if they did not exist. For surfaces that strangers use, because
   * `config.github.token` may read private code. Default false.
   */
  publicOnly?: boolean;
  /**
   * Receives the commit and the diff under review, once, before the first model call. Only for GitHub targets that are
   * proven public, whatever `publicOnly` says. Not redacted yet (`redactReviewedSource`). What it throws is ignored.
   */
  onSource?: (reviewed: ReviewedSource) => void;
}

/**
 * Options of `reviewSource`: those of `reviewTarget` without the GitHub plumbing (`config`, `fetch`, `publicOnly`,
 * `onSource`: the caller built the source), plus the display `label` of what is reviewed (e.g. `o/r#12`,
 * `demo/<slug>`, a directory name). The label is shown in the source step and returned as `outcome.label`; it never
 * reaches the model (the agents' prompts use the source's own `info().label`). A blank label falls back to the source's
 * `info().label`.
 */
export type ReviewSourceOptions = Omit<ReviewTargetOptions, "config" | "fetch" | "publicOnly" | "onSource"> & {
  label: string;
};

/**
 * What `reviewSource` returns: the run's outcome, with `label` set to the caller's display label. A single-agent
 * outcome has no `mode` (unchanged since P1); a multi-agent one has `mode: "multi-agent"` plus `reported`, `verdicts`,
 * `proofs` and `sandbox`, so `outcome.mode === "multi-agent"` narrows it.
 */
export type ReviewSourceOutcome = (AgentOutcome & { mode?: undefined }) | MultiAgentOutcome;

/**
 * What `reviewTarget` returns: the run's outcome (`ReviewSourceOutcome`) and the target the input resolved to. `label`
 * is the display label `formatTargetLabel(target)` (`o/r#12`, `demo/<slug>`), which for a demo differs from the
 * slug-free label its source shows the model.
 */
export type ReviewTargetOutcome = ReviewSourceOutcome & {
  target: ReviewTarget;
};

/**
 * Reviews the GitHub pull request or repository named by `input.url`, or the demo example named by `input.demo`, in
 * `options.mode` (default `single-agent`). `input` and `mode` are untrusted: they are validated by
 * `parseReviewTargetInput` and `parseReviewMode` (`InputError` with `issues` on failure), then the limits are resolved,
 * the source is built (`createSourceForTarget`, token from `config.github.token`, file-size limit from the limits) and
 * the run is handed to `reviewSource` with the same run id, mode, limits and the target's display label (so
 * `runAgentReview` or `runMultiAgentReview`, with `options.sandbox`, runs it). Throws the run's typed error
 * (`SourceError`, `ProviderError`, ...) after its `error` event.
 */
export async function reviewTarget(input: unknown, options: ReviewTargetOptions): Promise<ReviewTargetOutcome> {
  const runId = options.runId ?? globalThis.crypto.randomUUID();

  let target: ReviewTarget;
  let mode: ReviewMode;
  let limits: AgentLimits;
  let source: CodeSource;
  try {
    // Validation order (P4-T12-02): target, mode, limits, then config and source, all before any source exists.
    target = parseReviewTargetInput(input);
    mode = parseReviewMode(options.mode);
    limits = resolveAgentLimits(options.limits);
    const config = options.config ?? getConfig();
    source = createSourceForTarget(target, {
      config,
      fetch: options.fetch,
      maxFileBytes: limits.maxFileBytes,
      publicOnly: options.publicOnly,
    });
    if (options.onSource) source = observeReviewedSource(source, options.onSource);
  } catch (error) {
    emitSetupError(runId, options.emit, error);
    throw error;
  }

  // `reviewSource` re-validates the already valid mode and limits (both idempotent) and owns the run from here.
  const outcome = await reviewSource(source, {
    provider: options.provider,
    mode,
    sandbox: options.sandbox,
    emit: options.emit,
    signal: options.signal,
    runId,
    limits,
    now: options.now,
    label: formatTargetLabel(target),
  });
  return { ...outcome, target };
}

/**
 * Reviews a `CodeSource` the caller built (P5-plan-01) in `options.mode` (default `single-agent`): the mode
 * (`parseReviewMode`) and limits (`resolveAgentLimits`) are validated first, and a failure emits exactly one `error`
 * event and is rethrown without touching the source; then `runAgentReview` (single-agent) or `runMultiAgentReview`
 * (multi-agent, with `options.sandbox`; ignored in single-agent mode) runs with the run id, limits and display label.
 * The chosen run owns its single terminal `done`/`error` event and wraps the source in `cachedSource` with the run's
 * `maxFileReads` budget; a source that is already a `cachedSource` keeps the stricter of the two budgets. Throws the
 * run's typed error (`SourceError`, `ProviderError`, ...) after its `error` event.
 */
export async function reviewSource(source: CodeSource, options: ReviewSourceOptions): Promise<ReviewSourceOutcome> {
  const runId = options.runId ?? globalThis.crypto.randomUUID();

  let mode: ReviewMode;
  let limits: AgentLimits;
  try {
    mode = parseReviewMode(options.mode);
    limits = resolveAgentLimits(options.limits);
  } catch (error) {
    emitSetupError(runId, options.emit, error);
    throw error;
  }

  // The display label is shown in the source step and never reaches the model: the agents' prompts use the source's
  // own `info().label`, which is also the outcome's label when the caller's label is blank.
  const label = options.label;
  const outcomeLabel = (fallback: string) => (label.trim() === "" ? fallback : label);
  const run = {
    provider: options.provider,
    source,
    emit: options.emit,
    signal: options.signal,
    runId,
    limits,
    label,
    now: options.now,
  };
  if (mode === "multi-agent") {
    const outcome = await runMultiAgentReview({ ...run, sandbox: options.sandbox ?? null });
    return { ...outcome, label: outcomeLabel(outcome.label) };
  }
  // Single-agent: `options.sandbox` is ignored (no proofs without the verifier's kept set).
  const outcome = await runAgentReview(run);
  return { ...outcome, label: outcomeLabel(outcome.label) };
}

/** Emits the single `error` event of a run that failed before the agent started (same contract as `reviewCode`). */
function emitSetupError(runId: string, sink: RunEventSink | undefined, error: unknown): void {
  if (!sink) return;
  try {
    createRunEmitter(runId, sink).emit({ type: "error", ...toErrorInfo(error) });
  } catch {
    // Sinks must not throw (see RunEventSink); never let a failure to report the error replace the original error.
  }
}
