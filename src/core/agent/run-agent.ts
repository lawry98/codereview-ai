/**
 * The agent runner: the one review loop every surface (web route, GitHub App, MCP server, CLI) and every later phase
 * (P2 recordings, P3 evals, P4 parallel specialists) reuses, so none of them drives a model or emits events itself.
 *
 * - `runAgentLoop` runs one agent over a `CodeSource` on `LLMProvider.chat` tool calling and emits `step_started`,
 *   `tool_call`, `finding` and `tool_result` events on the caller's emitter. It never emits `done`/`error`, so several
 *   loops (P4 specialists, each with its own `stepPrefix` and `focus`) can share one emitter and one collector.
 * - `runAgentReview` owns a whole run: emitter, source step, finding collector, one loop, and exactly one terminal
 *   `done` or `error` event.
 *
 * Event contract: step_started(`source`, tool) -> per step step_started(`step-n`, review) -> per tool call
 * tool_call -> [finding] -> tool_result -> ... -> done | error. Each `finding` carries the `callId` of its
 * `report_finding` call and, when the loop has an `agent` id, each of its `step_started` events carries that id, so
 * events of parallel loops interleaved on one emitter can be attributed to their loop.
 *
 * Hard limits (`AgentLimits`) end a run with `done` (its `stopReason` says which limit, findings so far are kept);
 * provider and source failures and caller aborts end it with `error`, then rethrow.
 *
 * Security: tool calls come from a model that read untrusted code. Every call goes through `executeAgentTool`
 * (schema-validated, read-only, output fenced and capped); this file adds only trusted text to the conversation.
 */
import { InputError, ProviderError, toErrorInfo } from "../errors";
import { AGENT_ID_PATTERN, createRunEmitter, truncateText, type RunEmitter, type RunEventSink } from "../events";
import { runCostUsd } from "../llm/pricing";
import { addUsage } from "../llm/structured";
import type { LLMProvider, Message, TokenUsage, UserPart } from "../llm/types";
import { cachedSource } from "../source/cache";
import type { CodeSource, SourceFile } from "../source/types";
import { createFindingCollector, scoreFromFindings, type FindingCollector } from "./findings";
import { buildAgentSystemPrompt, buildAgentUserPrompt } from "./prompt";
import {
  buildAgentTools,
  executeAgentTool,
  summariseToolInput,
  type AgentToolFinish,
  type AgentToolResult,
} from "./tools";
import {
  resolveAgentLimits,
  type AgentLimits,
  type AgentLoopResult,
  type AgentOutcome,
  type AgentStopReason,
} from "./types";

/** Step id of the source-loading step emitted by `runAgentReview`. */
export const SOURCE_STEP_ID = "source";

/** Text-only turns answered with a nudge before the run stops with `no_tool_call`. */
export const MAX_TEXT_ONLY_NUDGES = 1;

/** The user message sent after a turn without tool calls. Trusted text written here. */
export const AGENT_NUDGE_MESSAGE =
  "You did not call a tool in your last reply. Continue the review only through tool calls: inspect the code with " +
  "the read-only tools, call report_finding once for each problem you can point to, and call finish exactly once " +
  "when you are done. Keep any text outside tool calls brief.";

/** Longest tool name written to `tool_call` / `tool_result` events (model-supplied, so bounded). */
const MAX_EVENT_TOOL_NAME_CHARS = 100;

/** Monotonic clock in milliseconds; drives the wall-time limit and `durationMs`. Tests inject one. */
export type AgentClock = () => number;

const defaultClock: AgentClock = () => performance.now();

export interface RunAgentLoopOptions {
  provider: LLMProvider;
  /**
   * The code under review. Wrapped with `cachedSource` and a `maxFileReads` budget (a no-op for an already cached
   * source): loops of one run should share one cached source so metadata, listings and files are fetched once and
   * every loop draws on one file-read budget.
   */
  source: CodeSource;
  /** Receives every event of this loop; shared with other loops of the same run (P4). */
  emitter: RunEmitter;
  /** Validates, de-duplicates and numbers findings; may be shared by parallel loops (P4). */
  findings: FindingCollector;
  /** The run's limits (re-resolved here, so they can never exceed `HARD_AGENT_LIMITS`). */
  limits: AgentLimits;
  /** Caller cancellation: an abort rejects the loop with the abort error (it is not a limit stop). */
  signal?: AbortSignal;
  /** (P4 specialists) What this agent concentrates on; added to the system prompt. Written by core, never users. */
  focus?: string | null;
  /** Prefix for this loop's step ids (`${stepPrefix}step-${n}`), so parallel loops on one emitter stay distinct. */
  stepPrefix?: string;
  /**
   * (P4) Id of this loop (`AGENT_ID_PATTERN`, e.g. a specialist id), stamped on every `step_started` it emits so
   * consumers can tell parallel loops apart. Unset: its events carry no `agent` (single-agent runs).
   */
  agent?: string;
  /** Clock for the wall-time limit; defaults to `performance.now()`. */
  now?: AgentClock;
}

type ToolResultPart = Extract<UserPart, { type: "tool_result" }>;

/** What one turn of the loop produced. */
interface TurnOutcome {
  /** True when the model answered without calling a tool. */
  textOnly: boolean;
  /** The first valid `finish` of the turn, if any. */
  finish: AgentToolFinish | null;
}

/** Total tokens of a usage record: input + output + cache reads and writes (what `maxTotalTokens` bounds). */
export function totalTokens(usage: TokenUsage): number {
  return usage.inputTokens + usage.outputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0);
}

/** `done.summary` for a run that stopped before the model called `finish`. */
export function stoppedEarlySummary(stopReason: AgentStopReason, findingCount: number): string {
  const findings = `${findingCount} ${findingCount === 1 ? "finding" : "findings"}`;
  return `Review stopped early (${stopReason}): ${findings} reported before the limit.`;
}

/**
 * Runs one review agent until it calls `finish` or a limit stops it. Per step: check the step and wall-time limits,
 * emit `step_started`, call `provider.chat` under the caller's signal and the run deadline, append the assistant
 * message verbatim (`providerMeta` intact), run its tool calls in order (tool_call -> [finding] -> tool_result), then
 * answer every call in one user message. Emits no `done`/`error`.
 *
 * Stops with: `finished` (after the turn in which `finish` succeeded), `step_limit`, `tool_call_limit` (calls beyond
 * the limit are answered with an error and not executed), `token_limit` (checked after each response), `time_limit`
 * (checked before each step; a deadline abort during a step also counts) or `no_tool_call` (the second turn without
 * a tool call; the first gets a nudge). Throws `InputError` for an invalid `agent` id (before any call),
 * `ProviderError('refusal')` on a refusal, rethrows provider and source errors, and rejects with the abort error when
 * the caller's signal aborts.
 */
export async function runAgentLoop(options: RunAgentLoopOptions): Promise<AgentLoopResult> {
  const { provider, emitter, findings: collector, signal } = options;
  const limits = resolveAgentLimits(options.limits);
  const now = options.now ?? defaultClock;
  const stepPrefix = options.stepPrefix ?? "";
  const agent = options.agent;
  if (agent !== undefined && !AGENT_ID_PATTERN.test(agent)) {
    // Ids are written by core; checked before any source or provider call instead of failing at the first emit.
    throw new InputError("Invalid agent id.", {
      issues: ["agent: Use lowercase letters, digits and hyphens, starting with a letter (at most 40 characters)"],
    });
  }
  const stepAgent = agent === undefined ? {} : { agent };
  const deadlineAt = now() + limits.maxWallTimeMs;
  // Returns the caller's wrapper if it already wrapped the source (shared budget); a smaller maxFileReads tightens it.
  const source = cachedSource(options.source, { maxFileReads: limits.maxFileReads });

  signal?.throwIfAborted();
  const info = await source.info({ signal });
  const changedFiles = await source.changedFiles({ signal });
  const hasDiff = changedFiles !== null && changedFiles.length > 0;

  const system = buildAgentSystemPrompt({ hasDiff, limits, focus: options.focus });
  const tools = buildAgentTools({ hasDiff });
  const messages: Message[] = [{ role: "user", content: buildAgentUserPrompt(info, changedFiles) }];

  let usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };
  let unansweredCalls = 0;
  let model = provider.model;
  let steps = 0;
  let toolCalls = 0;
  let textOnlyTurns = 0;
  let finish: AgentToolFinish | null = null;

  /** One model turn and its tool calls. Mutates the run state above; throws provider, source and abort errors. */
  const runTurn = async (stepId: string, stepSignal: AbortSignal): Promise<TurnOutcome> => {
    unansweredCalls += 1;
    const response = await provider.chat(
      // A copy: the history keeps growing, and providers (or tests) may hold on to the request.
      { system, messages: [...messages], tools, maxTokens: limits.maxOutputTokensPerTurn },
      { signal: stepSignal },
    );
    unansweredCalls -= 1;
    if (response.stopReason === "refusal") throw new ProviderError("refusal");
    usage = addUsage(usage, response.usage);
    if (response.model) model = response.model;
    messages.push(response.message);

    // `max_tokens` (or any stop) without tool calls counts as a text-only turn.
    if (response.toolCalls.length === 0) return { textOnly: true, finish: null };

    const results: ToolResultPart[] = [];
    let turnFinish: AgentToolFinish | null = null;
    for (const [index, call] of response.toolCalls.entries()) {
      toolCalls += 1;
      const callId = call.id || `${stepId}-call-${index + 1}`;
      const name = truncateText(String(call.name), MAX_EVENT_TOOL_NAME_CHARS) || "unknown";
      const input = summariseToolInput(String(call.name), call.input);
      emitter.emit({ type: "tool_call", stepId, callId, name, input });

      const result =
        toolCalls > limits.maxToolCalls
          ? refusedCall(limits.maxToolCalls)
          : await executeAgentTool(call, { source, collector, limits, hasDiff, signal: stepSignal });

      if (result.finding) emitter.emit({ type: "finding", finding: result.finding, callId });
      emitter.emit({ type: "tool_result", stepId, callId, name, ok: result.ok, summary: result.summary });
      if (result.finish && turnFinish === null) turnFinish = result.finish;
      const part: ToolResultPart = { type: "tool_result", callId: call.id, content: result.content };
      results.push(result.ok ? part : { ...part, isError: true });
    }
    messages.push({ role: "user", content: results });
    return { textOnly: false, finish: turnFinish };
  };

  let stopReason: AgentStopReason;
  for (;;) {
    signal?.throwIfAborted();
    if (steps >= limits.maxSteps) {
      stopReason = "step_limit";
      break;
    }
    const remaining = deadlineAt - now();
    if (remaining <= 0) {
      stopReason = "time_limit";
      break;
    }

    steps += 1;
    const stepId = `${stepPrefix}step-${steps}`;
    emitter.emit({ type: "step_started", stepId, label: `Step ${steps}`, kind: "review", ...stepAgent });

    const deadline = startDeadline(Math.min(remaining, limits.maxWallTimeMs));
    const stepSignal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
    let turn: TurnOutcome | null = null;
    try {
      turn = await runTurn(stepId, stepSignal);
    } catch (error) {
      // A caller abort (or any failure while the caller is not out of time) is an error; the deadline is a limit.
      if (signal?.aborted || !deadline.signal.aborted) throw error;
    } finally {
      deadline.clear();
    }
    if (turn === null) {
      stopReason = "time_limit";
      break;
    }

    if (turn.finish) {
      finish = turn.finish;
      stopReason = "finished";
      break;
    }
    if (turn.textOnly) {
      textOnlyTurns += 1;
      if (textOnlyTurns > MAX_TEXT_ONLY_NUDGES) {
        stopReason = "no_tool_call";
        break;
      }
    }
    if (toolCalls >= limits.maxToolCalls) {
      stopReason = "tool_call_limit";
      break;
    }
    if (totalTokens(usage) >= limits.maxTotalTokens) {
      stopReason = "token_limit";
      break;
    }
    if (turn.textOnly) messages.push({ role: "user", content: AGENT_NUDGE_MESSAGE });
  }

  return {
    summary: finish?.summary ?? null,
    overallScore: finish?.overallScore ?? null,
    usage,
    unansweredCalls,
    steps,
    toolCalls,
    stopReason,
    model,
  };
}

/** The answer to a tool call made after `maxToolCalls` was used up. */
function refusedCall(maxToolCalls: number): AgentToolResult {
  return {
    ok: false,
    content:
      `Error: this review has used its limit of ${maxToolCalls} tool calls, so this call was not executed. ` +
      "The review is ending.",
    summary: `Not executed: tool-call limit (${maxToolCalls}) reached`,
  };
}

/** A signal that aborts after `ms` milliseconds (the run's remaining wall time). Call `clear` when the step ends. */
function startDeadline(ms: number): { signal: AbortSignal; clear(): void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new DOMException("The agent run reached its wall-time limit.", "TimeoutError"));
  }, ms);
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}

export interface RunAgentReviewOptions {
  provider: LLMProvider;
  /** The code under review; wrapped once with `cachedSource` and the run's `maxFileReads` budget. */
  source: CodeSource;
  /** Receives the run's events in order. Errors thrown by the sink are ignored so they cannot break a run. */
  emit?: RunEventSink;
  signal?: AbortSignal;
  /** Run id stamped on events; defaults to a random UUID. */
  runId?: string;
  /** Overrides of `DEFAULT_AGENT_LIMITS`, resolved with `resolveAgentLimits` (never above the hard caps). */
  limits?: Partial<AgentLimits> | null;
  /**
   * Display label of the target (e.g. `owner/repo#12`) for the source step, so it can be shown before the source
   * answers. Defaults to the source's own `info().label` (the step is then emitted once that has loaded).
   */
  label?: string | null;
  /** Clock for the wall-time limit and `durationMs`; defaults to `performance.now()`. */
  now?: AgentClock;
}

/**
 * Reviews a whole target with one agent and owns its event stream: emits step_started(`source`), loads the target's
 * metadata and diff, runs `runAgentLoop` with a fresh finding collector (findings must name a listed file), then emits
 * `done` with the model's `finish` summary and score, or, when a limit stopped the run first, a "Review stopped early"
 * summary and `scoreFromFindings`. Source and provider errors and caller aborts emit one `error` event and are
 * rethrown. Exactly one terminal event per run.
 */
export async function runAgentReview(options: RunAgentReviewOptions): Promise<AgentOutcome> {
  const { provider, signal } = options;
  const now = options.now ?? defaultClock;
  const startedAt = now();
  const runId = options.runId ?? globalThis.crypto.randomUUID();
  const sink = options.emit;
  const emitter = createRunEmitter(runId, (event) => {
    try {
      sink?.(event);
    } catch {
      // Sinks must not throw (see RunEventSink); a failing consumer (e.g. a closed stream) must not fail the run.
    }
  });
  let terminalEmitted = false;

  try {
    const limits = resolveAgentLimits(options.limits);
    // Wrapped once per run, so every loop sharing this source (P4 specialists) shares one file-read budget.
    const source = cachedSource(options.source, { maxFileReads: limits.maxFileReads });
    const emitSourceStep = (label: string) =>
      emitter.emit({ type: "step_started", stepId: SOURCE_STEP_ID, label: `Fetching ${label}`, kind: "tool" });

    const presetLabel = options.label?.trim() || null;
    if (presetLabel) emitSourceStep(presetLabel);
    signal?.throwIfAborted();
    const info = await source.info({ signal });
    if (!presetLabel) emitSourceStep(info.label);
    // Loaded here so a failing source surfaces in the source step; the loop reads the cached value.
    await source.changedFiles({ signal });

    const collector = createFindingCollector({
      maxFindings: limits.maxFindings,
      isKnownFile: knownFileCheck(source, signal),
    });
    const loop = await runAgentLoop({ provider, source, emitter, findings: collector, limits, signal, now });

    const findings = collector.list();
    const { summary, overallScore } =
      loop.stopReason === "finished" && loop.summary !== null && loop.overallScore !== null
        ? { summary: loop.summary, overallScore: loop.overallScore }
        : { summary: stoppedEarlySummary(loop.stopReason, findings.length), overallScore: scoreFromFindings(findings) };
    const durationMs = Math.max(0, Math.round(now() - startedAt));
    const costUsd = runCostUsd({
      provider: provider.id,
      simulated: provider.simulated,
      usage: loop.usage,
      unansweredCalls: loop.unansweredCalls,
      models: [loop.model],
    });

    const outcome: AgentOutcome = {
      runId,
      result: { summary, overallScore, findings, improvedCode: null },
      usage: loop.usage,
      provider: provider.id,
      model: loop.model,
      simulated: provider.simulated,
      durationMs,
      label: info.label,
      steps: loop.steps,
      stopReason: loop.stopReason,
    };
    emitter.emit({
      type: "done",
      summary,
      overallScore,
      findingCount: findings.length,
      usage: loop.usage,
      provider: provider.id,
      model: loop.model,
      simulated: provider.simulated,
      durationMs,
      stopReason: loop.stopReason,
      steps: loop.steps,
      ...(costUsd === undefined ? {} : { costUsd }),
    });
    terminalEmitted = true;
    return outcome;
  } catch (error) {
    if (!terminalEmitted) {
      try {
        emitter.emit({ type: "error", ...toErrorInfo(error) });
      } catch {
        // Never let a failure to report the error replace the original error.
      }
    }
    throw error;
  }
}

/** `isKnownFile` for the collector: the path is in the source's listing (one Set per listing, cached by the source). */
export function knownFileCheck(source: CodeSource, signal?: AbortSignal): (path: string) => Promise<boolean> {
  let listing: readonly SourceFile[] | null = null;
  let paths = new Set<string>();
  return async (path) => {
    const files = await source.listFiles({ signal });
    if (files !== listing) {
      listing = files;
      paths = new Set(files.map((file) => file.path));
    }
    return paths.has(path);
  };
}
