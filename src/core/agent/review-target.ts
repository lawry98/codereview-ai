/**
 * The single entry point for reviewing a GitHub pull request or repository, or a bundled demo example:
 * `{ url } | { demo }` -> target (`parseReviewTargetInput`) -> source -> one agent run. The web routes and later the
 * CLI, MCP server and GitHub App call `reviewTarget` (or `parseReviewTargetInput` to validate a body first); none of
 * them parses URLs, builds GitHub clients or drives the agent itself.
 *
 * Event contract: invalid input (bad body, URL that `parseGitHubUrl` rejects, unknown demo example, invalid
 * configuration) emits only one `error` event, like `reviewCode`; otherwise the stream is `runAgentReview`'s (source
 * step -> agent steps -> exactly one `done` or `error`). Errors are always rethrown after their event is emitted.
 */
import { z } from "zod";

import { type CoreConfig, getConfig } from "../config";
import { formatIssues, InputError, toErrorInfo } from "../errors";
import { isDemoSlug } from "../demo/catalog";
import { UNKNOWN_DEMO_MESSAGE } from "../demo/source";
import { createRunEmitter, type RunEventSink } from "../events";
import { formatTargetLabel, MAX_GITHUB_URL_LENGTH, parseGitHubUrl } from "../github/url";
import type { LLMProvider } from "../llm/types";
import { createSourceForTarget } from "../source/resolve";
import { DemoTargetSchema, type ReviewTarget } from "../source/types";
import { type AgentClock, runAgentReview } from "./run-agent";
import { type AgentLimits, type AgentOutcome, resolveAgentLimits } from "./types";

const URL_REQUIRED_MESSAGE = "Enter a GitHub pull request or repository URL.";
const DEMO_REQUIRED_MESSAGE = "Choose a demo example.";
const BOTH_TARGETS_MESSAGE = "Send either a GitHub URL or a demo example, not both.";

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

export interface ReviewTargetOptions {
  provider: LLMProvider;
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
}

/**
 * What `reviewTarget` returns: the agent run's outcome and the target the input resolved to. `label` is the display
 * label `formatTargetLabel(target)` (`o/r#12`, `demo/<slug>`), which for a demo differs from the slug-free label its
 * source shows the model.
 */
export type ReviewTargetOutcome = AgentOutcome & { target: ReviewTarget };

/**
 * Reviews the GitHub pull request or repository named by `input.url`, or the demo example named by `input.demo`, with
 * one agent. `input` is untrusted: it is validated by `parseReviewTargetInput` (`InputError` with `issues` on
 * failure), then the limits are resolved, the source is built (`createSourceForTarget`, token from
 * `config.github.token`) and `runAgentReview` runs with the target's display label. Throws the run's typed error
 * (`SourceError`, `ProviderError`, ...) after its `error` event.
 */
export async function reviewTarget(input: unknown, options: ReviewTargetOptions): Promise<ReviewTargetOutcome> {
  const runId = options.runId ?? globalThis.crypto.randomUUID();

  let target: ReviewTarget;
  let limits: AgentLimits;
  let source: ReturnType<typeof createSourceForTarget>;
  try {
    target = parseReviewTargetInput(input);
    limits = resolveAgentLimits(options.limits);
    const config = options.config ?? getConfig();
    source = createSourceForTarget(target, { config, fetch: options.fetch, maxFileBytes: limits.maxFileBytes });
  } catch (error) {
    emitSetupError(runId, options.emit, error);
    throw error;
  }

  // runAgentReview owns the run from here, including its single terminal done/error event. The display label (shown
  // in the source step) never reaches the model: the agent's prompt uses the source's own `info().label`.
  const label = formatTargetLabel(target);
  const outcome = await runAgentReview({
    provider: options.provider,
    source,
    emit: options.emit,
    signal: options.signal,
    runId,
    limits,
    label,
    now: options.now,
  });
  return { ...outcome, label, target };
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
