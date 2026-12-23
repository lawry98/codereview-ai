/**
 * The single entry point for reviewing a GitHub pull request or repository: `{ url }` -> target -> source -> one
 * agent run. The web route (P1-T11) and later the CLI, MCP server and GitHub App call `reviewTarget`; none of them
 * parses URLs, builds GitHub clients or drives the agent itself.
 *
 * Event contract: invalid input (bad body, URL that `parseGitHubUrl` rejects, invalid configuration) emits only one
 * `error` event, like `reviewCode`; otherwise the stream is `runAgentReview`'s (source step -> agent steps -> exactly
 * one `done` or `error`). Errors are always rethrown after their event is emitted.
 */
import { z } from "zod";

import { type CoreConfig, getConfig } from "../config";
import { formatIssues, InputError, toErrorInfo } from "../errors";
import { createRunEmitter, type RunEventSink } from "../events";
import { formatTargetLabel, MAX_GITHUB_URL_LENGTH, parseGitHubUrl } from "../github/url";
import type { LLMProvider } from "../llm/types";
import { createSourceForTarget } from "../source/resolve";
import type { ReviewTarget } from "../source/types";
import { type AgentClock, runAgentReview } from "./run-agent";
import { type AgentLimits, type AgentOutcome, resolveAgentLimits } from "./types";

const URL_REQUIRED_MESSAGE = "Enter a GitHub pull request or repository URL.";

/** Body accepted by `reviewTarget` (and `POST /api/review`). The URL itself is checked by `parseGitHubUrl`. */
export const ReviewTargetInputSchema = z.object(
  {
    url: z
      .string({ error: URL_REQUIRED_MESSAGE })
      .trim()
      .min(1, { error: URL_REQUIRED_MESSAGE })
      .max(MAX_GITHUB_URL_LENGTH, { error: `The URL is too long (at most ${MAX_GITHUB_URL_LENGTH} characters).` }),
  },
  { error: URL_REQUIRED_MESSAGE },
);

export type ReviewTargetInput = z.infer<typeof ReviewTargetInputSchema>;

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

/** What `reviewTarget` returns: the agent run's outcome and the target the URL resolved to. */
export type ReviewTargetOutcome = AgentOutcome & { target: ReviewTarget };

/**
 * Reviews the GitHub pull request or repository named by `input.url` with one agent. `input` is untrusted: it is
 * validated with `ReviewTargetInputSchema` and `parseGitHubUrl` (`InputError` with `issues` on failure), then the
 * limits are resolved, the source is built (`createSourceForTarget`, token from `config.github.token`) and
 * `runAgentReview` runs with the target's label. Throws the run's typed error (`SourceError`, `ProviderError`, ...)
 * after its `error` event.
 */
export async function reviewTarget(input: unknown, options: ReviewTargetOptions): Promise<ReviewTargetOutcome> {
  const runId = options.runId ?? globalThis.crypto.randomUUID();

  let target: ReviewTarget;
  let limits: AgentLimits;
  let source: ReturnType<typeof createSourceForTarget>;
  try {
    const parsed = ReviewTargetInputSchema.safeParse(input);
    if (!parsed.success) {
      throw new InputError(parsed.error.issues[0]?.message ?? URL_REQUIRED_MESSAGE, {
        issues: formatIssues(parsed.error.issues),
      });
    }
    target = parseGitHubUrl(parsed.data.url);
    limits = resolveAgentLimits(options.limits);
    const config = options.config ?? getConfig();
    source = createSourceForTarget(target, { config, fetch: options.fetch, maxFileBytes: limits.maxFileBytes });
  } catch (error) {
    emitSetupError(runId, options.emit, error);
    throw error;
  }

  // runAgentReview owns the run from here, including its single terminal done/error event.
  const outcome = await runAgentReview({
    provider: options.provider,
    source,
    emit: options.emit,
    signal: options.signal,
    runId,
    limits,
    label: formatTargetLabel(target),
    now: options.now,
  });
  return { ...outcome, target };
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
