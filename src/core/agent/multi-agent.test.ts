import { describe, expect, it } from "vitest";

import { InputError, ProviderError, SourceError } from "../errors";
import { getDemoExample } from "../demo/catalog";
import { createDemoSource } from "../demo/source";
import { BUDGET_EXCEEDED_MESSAGE, BudgetExceededError } from "../evals/budget";
import { isTerminalEvent, RunEventSchema, type RunEvent, type RunEventOf } from "../events";
import { createMockProvider, MOCK_MODEL, mockTextResponse, mockToolCallResponse } from "../llm/mock";
import type { ChatRequest, ChatResponse, LLMProvider, TokenUsage, ToolCall } from "../llm/types";
import type { Finding, FindingCategory } from "../review/schema";
import { createMemorySource } from "../source/memory";
import type { CodeSource } from "../source/types";
import { scoreFromFindings } from "./findings";
import { compareFindingIds, mergeDuplicateReason } from "./merge";
import {
  MERGE_STEP_ID,
  MERGE_STEP_LABEL,
  multiAgentStopReason,
  multiAgentSummary,
  resolveSpecialists,
  runMultiAgentReview,
  type MultiAgentOutcome,
  type RunMultiAgentReviewOptions,
} from "./multi-agent";
import { SOURCE_STEP_ID, totalTokens } from "./run-agent";
import { SPECIALIST_IDS, SPECIALISTS, splitRunLimits, type Specialist, type SpecialistId } from "./specialists";
import { resolveAgentLimits } from "./types";
import { DEFAULT_VERIFIER_CONCURRENCY, NOT_VERIFIED_PREFIX, VERIFY_STEP_ID, verifyStepLabel } from "./verifier";
import { FINDING_VERDICT_FORMAT } from "./verify-protocol";

// ---------------------------------------------------------------------------------------------------------------
// Fixtures and helpers
// ---------------------------------------------------------------------------------------------------------------

const SLUG = "ts-sql-injection";

/** 100 lines, so scripted findings can sit far enough apart that the merge step keeps them all. */
const BIG_TS = Array.from({ length: 100 }, (_, i) => `const line${i + 1} = ${i + 1};`).join("\n");

const FILES: Record<string, string> = {
  "src/a.ts": "export const a = 1;\n",
  "src/b.ts": "export const b = 2;\n",
  "src/big.ts": BIG_TS,
};

const REASON_TIME = `${NOT_VERIFIED_PREFIX}the run's time limit was reached.`;
const REASON_TOKENS = `${NOT_VERIFIED_PREFIX}the run's token budget is used up.`;
const REASON_FILE_READ_BUDGET = `${NOT_VERIFIED_PREFIX}the run's file-read budget is used up, so the cited code could not be read.`;
const SCRIPTED_KEEP = "Scripted: the excerpt shows the problem.";

/** A source over `files` (a repository target: no diff) that records every call reaching it. */
function countingSource(files: Record<string, string> = FILES): CodeSource & { reads: string[]; calls: string[] } {
  const inner = createMemorySource({ info: { label: "acme/shop" }, files, changedFiles: null });
  const reads: string[] = [];
  const calls: string[] = [];
  return {
    kind: inner.kind,
    reads,
    calls,
    info: (o) => {
      calls.push("info");
      return inner.info(o);
    },
    changedFiles: (o) => {
      calls.push("changedFiles");
      return inner.changedFiles(o);
    },
    listFiles: (o) => {
      calls.push("listFiles");
      return inner.listFiles(o);
    },
    readFile: (path, o) => {
      calls.push("readFile");
      reads.push(path);
      return inner.readFile(path, o);
    },
  };
}

let callCounter = 0;
function call(name: string, input: unknown = {}): ToolCall {
  callCounter += 1;
  return { id: `call_${callCounter}`, name, input };
}

const SPECIALIST_CATEGORY: Readonly<Record<SpecialistId, FindingCategory>> = {
  security: "security",
  correctness: "bug",
  performance: "performance",
  maintainability: "best_practice",
};

/** A distinct finding in `src/big.ts` for specialist `id`, turn `turn` (lines 3+ apart: nothing merges). */
function scriptedFinding(id: SpecialistId, turn: number): Finding {
  const index = SPECIALIST_IDS.indexOf(id);
  return {
    category: SPECIALIST_CATEGORY[id],
    severity: "warning",
    file: "src/big.ts",
    line: 1 + index * 24 + (turn - 1) * 3,
    endLine: null,
    issue: `Scripted ${id} problem ${turn}.`,
    suggestion: "Fix it.",
    fixedCode: null,
  };
}

const readFile = (path: string) => call("read_file", { path, startLine: null, endLine: null });
const report = (finding: Finding) => call("report_finding", finding);
const finish = (summary = "Done.", overallScore = 8) => call("finish", { summary, overallScore });

function verdictResponse(decision: "kept" | "dropped", reason: string, opts: { usage?: TokenUsage; model?: string } = {}) {
  return mockTextResponse(JSON.stringify({ decision, reason }), opts);
}

/** The specialist whose focus is in a request's system prompt, or null (e.g. a verifier request). */
function specialistOf(req: ChatRequest): Specialist | null {
  return SPECIALISTS.find((entry) => req.system?.includes(entry.focus)) ?? null;
}

function isVerifierRequest(req: ChatRequest): boolean {
  return req.responseFormat?.name === FINDING_VERDICT_FORMAT;
}

interface AgentTurn {
  specialist: SpecialistId;
  /** 1-based turn of that specialist's loop. */
  turn: number;
  req: ChatRequest;
  signal?: AbortSignal;
}

interface ScriptedProviderOptions {
  /** Answers a specialist's turn (called once per agent request). */
  agent(turn: AgentTurn): ChatResponse | Promise<ChatResponse>;
  /** Answers verifier call number `index` (1-based); default: kept with `SCRIPTED_KEEP`. */
  verifier?(index: number, req: ChatRequest, signal?: AbortSignal): ChatResponse | Promise<ChatResponse>;
  id?: LLMProvider["id"];
  simulated?: boolean;
}

type ScriptedProvider = LLMProvider & { requests: ChatRequest[]; usage: TokenUsage };

/**
 * A provider that routes each request by who sent it: specialist turns by the focus in the system prompt (so the
 * answer does not depend on how the parallel loops interleave), verifier calls by their response format. Records
 * every request and sums the usage of every response.
 */
function scriptedProvider(options: ScriptedProviderOptions): ScriptedProvider {
  const requests: ChatRequest[] = [];
  let verifierCalls = 0;
  const provider: ScriptedProvider = {
    id: options.id ?? "mock",
    model: MOCK_MODEL,
    simulated: options.simulated ?? true,
    requests,
    usage: { inputTokens: 0, outputTokens: 0 },
    async chat(req, opts) {
      opts?.signal?.throwIfAborted();
      requests.push(req);
      let response: ChatResponse;
      if (isVerifierRequest(req)) {
        verifierCalls += 1;
        response = options.verifier
          ? await options.verifier(verifierCalls, req, opts?.signal)
          : verdictResponse("kept", SCRIPTED_KEEP);
      } else {
        const specialist = specialistOf(req);
        if (specialist === null) throw new Error("request from neither a specialist nor the verifier");
        const turn = req.messages.filter((message) => message.role === "assistant").length + 1;
        response = await options.agent({ specialist: specialist.id, turn, req, signal: opts?.signal });
      }
      provider.usage = {
        inputTokens: provider.usage.inputTokens + response.usage.inputTokens,
        outputTokens: provider.usage.outputTokens + response.usage.outputTokens,
      };
      return response;
    },
    stream: () => {
      throw new Error("stream is not used by the orchestrator");
    },
  };
  return provider;
}

/** Wraps a provider and sums the usage of every response (to check `done.usage`). */
function metered(base: LLMProvider): LLMProvider & { usage: TokenUsage } {
  const wrapper = {
    id: base.id,
    model: base.model,
    simulated: base.simulated,
    usage: { inputTokens: 0, outputTokens: 0 } as TokenUsage,
    async chat(req: ChatRequest, opts?: Parameters<LLMProvider["chat"]>[1]) {
      const response = await base.chat(req, opts);
      wrapper.usage = {
        inputTokens: wrapper.usage.inputTokens + response.usage.inputTokens,
        outputTokens: wrapper.usage.outputTokens + response.usage.outputTokens,
      };
      return response;
    },
    stream: (req: ChatRequest, opts?: Parameters<LLMProvider["stream"]>[1]) => base.stream(req, opts),
  };
  return wrapper;
}

/** Waits until `signal` aborts, then rejects with its reason (a call that hangs until it is cancelled). */
function hang(signal: AbortSignal | undefined, onAbort?: () => void): Promise<ChatResponse> {
  return new Promise<ChatResponse>((_, reject) => {
    if (!signal) return reject(new Error("no signal passed to chat"));
    signal.addEventListener(
      "abort",
      () => {
        onAbort?.();
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

type Setup = Partial<Omit<RunMultiAgentReviewOptions, "provider" | "emit">> & { provider: LLMProvider };

async function run(setup: Setup): Promise<{ outcome: MultiAgentOutcome; events: RunEvent[] }> {
  const events: RunEvent[] = [];
  const outcome = await runMultiAgentReview({
    source: countingSource(),
    runId: "run-multi",
    emit: (event) => events.push(event),
    ...setup,
  });
  return { outcome, events };
}

async function runExpectingError(setup: Setup): Promise<{ error: unknown; events: RunEvent[] }> {
  const events: RunEvent[] = [];
  let thrown: unknown = null;
  try {
    await runMultiAgentReview({
      source: countingSource(),
      runId: "run-multi",
      emit: (event) => events.push(event),
      ...setup,
    });
  } catch (error) {
    thrown = error;
  }
  expect(thrown).not.toBeNull();
  return { error: thrown, events };
}

/** Every event is valid, `seq` counts up from 0 and the run ends with exactly one terminal event. */
function expectValidStream(events: RunEvent[]) {
  for (const event of events) expect(RunEventSchema.parse(event)).toEqual(event);
  expect(events.map((event) => event.seq)).toEqual(events.map((_, index) => index));
  expect(new Set(events.map((event) => event.runId)).size).toBe(1);
  expect(events.filter((event) => isTerminalEvent(event))).toHaveLength(1);
  expect(isTerminalEvent(events[events.length - 1])).toBe(true);
}

function ofType<T extends RunEvent["type"]>(events: RunEvent[], type: T): RunEventOf<T>[] {
  return events.filter((event): event is RunEventOf<T> => event.type === type);
}

function doneEvent(events: RunEvent[]): RunEventOf<"done"> {
  const last = events[events.length - 1];
  if (last?.type !== "done") throw new Error(`expected done, got ${last?.type}`);
  return last;
}

function errorEvent(events: RunEvent[]): RunEventOf<"error"> {
  const last = events[events.length - 1];
  if (last?.type !== "error") throw new Error(`expected error, got ${last?.type}`);
  return last;
}

function stepIds(events: RunEvent[]): string[] {
  return ofType(events, "step_started").map((event) => event.stepId);
}

/** Every text the model sees in a request: system prompt, user text and tool results, assistant text. */
function requestTexts(req: ChatRequest): string[] {
  const texts = [req.system ?? ""];
  for (const message of req.messages) {
    if (typeof message.content === "string") texts.push(message.content);
    else
      for (const part of message.content) {
        if (part.type === "text") texts.push(part.text);
        else if (part.type === "tool_result") texts.push(part.content);
      }
  }
  return texts;
}

/**
 * Finding id -> the specialist that reported it, from the events alone, by the rule the timeline uses for any provider
 * (P4-T14-02): the event right after a finding is its own call's `tool_result` (same `callId`), which a loop emits back
 * to back with the finding and which names the loop's step.
 */
function reportersFromEvents(events: RunEvent[]): Map<string, string> {
  const reporters = new Map<string, string>();
  events.forEach((event, index) => {
    if (event.type !== "finding") return;
    const next = events[index + 1];
    if (next?.type !== "tool_result" || next.callId !== event.callId) throw new Error("finding not followed by its result");
    reporters.set(event.finding.id, next.stepId.slice(0, next.stepId.indexOf("/")));
  });
  return reporters;
}

/** Events without the fields that legitimately differ between two runs (timestamps and durations). */
function stable(events: RunEvent[]): unknown[] {
  return events.map((event) => {
    const copy: Record<string, unknown> = { ...event };
    delete copy.ts;
    delete copy.durationMs;
    return copy;
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------------------------

describe("runMultiAgentReview", () => {
  it("runs four Mock specialists in parallel on a demo example, merges their duplicates and verifies the rest", async () => {
    const mock = createMockProvider();
    const provider = metered(mock);
    const { outcome, events } = await run({ provider, source: createDemoSource(SLUG) });
    expectValidStream(events);

    // Source step first (no agent), then the four loops interleaved, then merge and verify.
    const steps = ofType(events, "step_started");
    expect(steps[0]).toMatchObject({ stepId: SOURCE_STEP_ID, kind: "tool" });
    expect(steps[0]).not.toHaveProperty("agent");
    const loopSteps = steps.filter((step) => step.agent !== undefined);
    expect(loopSteps).toHaveLength(steps.length - 3);
    expect(new Set(loopSteps.map((step) => step.stepId)).size).toBe(loopSteps.length);
    for (const step of loopSteps) {
      expect(step.stepId.startsWith(`${step.agent}/step-`)).toBe(true);
      expect(step.kind).toBe("review");
    }
    expect([...new Set(loopSteps.map((step) => step.agent))]).toEqual([...SPECIALIST_IDS]);
    expect(loopSteps.slice(0, 4).map((step) => step.stepId)).toEqual(SPECIALIST_IDS.map((id) => `${id}/step-1`));
    const lastSecurityStep = loopSteps.map((step) => step.agent).lastIndexOf("security");
    expect(lastSecurityStep).toBeGreaterThan(loopSteps.findIndex((step) => step.agent === "maintainability"));
    const [merge, verify] = steps.slice(-2);
    expect(merge).toMatchObject({ stepId: MERGE_STEP_ID, label: MERGE_STEP_LABEL, kind: "other" });
    expect(verify).toMatchObject({ stepId: VERIFY_STEP_ID, kind: "verify" });
    expect(merge).not.toHaveProperty("agent");
    expect(verify).not.toHaveProperty("agent");

    // Every tool event belongs to a loop step that was started before it.
    const started = new Set<string>();
    for (const event of events) {
      if (event.type === "step_started") started.add(event.stepId);
      if (event.type === "tool_call" || event.type === "tool_result") expect(started.has(event.stepId)).toBe(true);
    }

    // Findings: run-unique ids in id order; the Mock reports each critical finding from every specialist.
    const reported = outcome.reported;
    expect(ofType(events, "finding").map((event) => event.finding)).toEqual(reported);
    expect(reported.map((finding) => finding.id)).toEqual(reported.map((_, index) => `f${index + 1}`));
    const reporters = reportersFromEvents(events);
    // Tool-call ids are unique across the run (focused Mock ids carry the focus, P4-BV4-01), so `callId` alone names
    // one call, in the reporting specialist's lane.
    const toolCalls = ofType(events, "tool_call");
    expect(new Set(toolCalls.map((call) => call.callId)).size).toBe(toolCalls.length);
    for (const event of ofType(events, "finding")) {
      const call = toolCalls.find((candidate) => candidate.callId === event.callId);
      expect(call?.name).toBe("report_finding");
      expect(call?.stepId.startsWith(`${reporters.get(event.finding.id)}/`)).toBe(true);
    }
    const mergeVerdicts = ofType(events, "verdict").filter((event) => event.stage === "merge");
    const verifyVerdicts = ofType(events, "verdict").filter((event) => event.stage === "verify");
    expect(mergeVerdicts.length).toBeGreaterThan(0);
    const criticals = outcome.reported.filter((finding) => finding.severity === "critical");
    const keptCriticals = criticals.filter((finding) => !mergeVerdicts.some((v) => v.findingId === finding.id));
    expect(keptCriticals.length).toBeGreaterThan(0);
    for (const kept of keptCriticals) {
      const duplicates = mergeVerdicts.filter((v) => v.reason === mergeDuplicateReason(kept.id));
      expect(duplicates).toHaveLength(3);
      const duplicateReporters = duplicates.map((v) => reporters.get(v.findingId));
      expect(new Set([reporters.get(kept.id), ...duplicateReporters])).toEqual(new Set(SPECIALIST_IDS));
    }
    for (const verdict of mergeVerdicts) expect(verdict.decision).toBe("dropped");

    // Exactly one verdict per reported finding; merge verdicts come first, each stage in id order.
    const verdictIds = ofType(events, "verdict").map((event) => event.findingId);
    expect([...verdictIds].sort(compareFindingIds)).toEqual(reported.map((finding) => finding.id));
    expect(ofType(events, "verdict")).toEqual([...mergeVerdicts, ...verifyVerdicts]);
    for (const list of [mergeVerdicts, verifyVerdicts]) {
      const ids = list.map((v) => v.findingId);
      expect(ids).toEqual([...ids].sort(compareFindingIds));
    }
    expect(verify.label).toBe(verifyStepLabel(verifyVerdicts.length));
    for (const verdict of verifyVerdicts) expect(verdict.reason).toMatch(/^Simulated check \(Mock provider/);
    expect(outcome.verdicts).toEqual(
      ofType(events, "verdict").map(({ findingId, decision, reason, stage }) => ({ findingId, decision, reason, stage })),
    );

    // done: the kept findings, deterministic counts summary, sums of usage and steps.
    const kept = outcome.result.findings;
    const keptIds = verifyVerdicts.filter((v) => v.decision === "kept").map((v) => v.findingId);
    expect(kept.map((finding) => finding.id)).toEqual(keptIds);
    const done = doneEvent(events);
    const agentRequests = mock.requests.filter((req) => !isVerifierRequest(req));
    const verifierRequests = mock.requests.filter((req) => isVerifierRequest(req));
    expect(verifierRequests).toHaveLength(verifyVerdicts.length);
    expect(agentRequests).toHaveLength(loopSteps.length);
    expect(done).toMatchObject({
      findingCount: kept.length,
      overallScore: scoreFromFindings(kept),
      provider: "mock",
      model: MOCK_MODEL,
      simulated: true,
      stopReason: "finished",
      steps: loopSteps.length + verifierRequests.length,
      usage: provider.usage,
      mode: "multi-agent",
      sandbox: "off",
    });
    expect(done.summary).toBe(
      multiAgentSummary({
        simulated: true,
        specialists: 4,
        reported: reported.length,
        merged: mergeVerdicts.length,
        kept: kept.length,
        dropped: verifyVerdicts.length - kept.length,
      }),
    );
    expect(done.summary).toMatch(
      /^Simulated multi-agent review: 4 specialists reported \d+ findings; \d+ merged as duplicates; the verifier kept \d+ and dropped \d+\.$/,
    );

    expect(outcome).toMatchObject({
      runId: "run-multi",
      result: { summary: done.summary, overallScore: done.overallScore, improvedCode: null },
      usage: done.usage,
      provider: "mock",
      model: MOCK_MODEL,
      simulated: true,
      durationMs: done.durationMs,
      label: getDemoExample(SLUG)?.pr.title,
      steps: done.steps,
      stopReason: "finished",
      mode: "multi-agent",
      proofs: [],
      sandbox: "off",
    });

    // Each specialist request carries its own focus only; no case slug, gallery text or answer key reaches a model.
    for (const req of agentRequests) {
      const own = specialistOf(req);
      expect(own).not.toBeNull();
      for (const other of SPECIALISTS) {
        if (other !== own) expect(req.system).not.toContain(other.focus);
      }
    }
    const example = getDemoExample(SLUG);
    if (example === null) throw new Error("demo example missing");
    const forbidden = [
      example.slug,
      example.title,
      example.summary,
      ...example.answerKey.bugs.flatMap((bug) => [bug.title, bug.explanation]),
    ];
    for (const req of mock.requests) {
      const text = requestTexts(req).join("\n");
      for (const phrase of forbidden) expect(text).not.toContain(phrase);
    }
  });

  it("is deterministic: two runs give the same events and outcome apart from timestamps and durations", async () => {
    const first = await run({ provider: createMockProvider(), source: createDemoSource(SLUG) });
    const second = await run({ provider: createMockProvider(), source: createDemoSource(SLUG) });
    expect(stable(second.events)).toEqual(stable(first.events));
    expect({ ...second.outcome, durationMs: 0 }).toEqual({ ...first.outcome, durationMs: 0 });
  });

  it("aborts the other specialists when one fails and emits one error, rethrowing it unchanged", async () => {
    const failure = new ProviderError("overloaded");
    const aborted: SpecialistId[] = [];
    const provider = scriptedProvider({
      agent: ({ specialist, turn, signal }) => {
        if (turn === 1) return mockToolCallResponse([readFile("src/a.ts")]);
        if (specialist === "correctness") throw failure;
        return hang(signal, () => aborted.push(specialist));
      },
    });
    const { error, events } = await runExpectingError({ provider });
    expect(error).toBe(failure);
    expectValidStream(events);
    expect(errorEvent(events)).toMatchObject({ code: "provider_overloaded", retryable: true });
    expect(aborted.length).toBeGreaterThan(0);
    expect(aborted).not.toContain("correctness");
    expect(stepIds(events)).not.toContain(MERGE_STEP_ID);
    expect(stepIds(events)).not.toContain(VERIFY_STEP_ID);
    expect(ofType(events, "done")).toHaveLength(0);
  });

  it("propagates a BudgetExceededError from a specialist call unchanged", async () => {
    const budget = new BudgetExceededError(0.5, 0.5);
    const provider = scriptedProvider({
      agent: ({ specialist, signal }) => (specialist === "maintainability" ? Promise.reject(budget) : hang(signal)),
    });
    const { error, events } = await runExpectingError({ provider });
    expect(error).toBe(budget);
    expect(error).toBeInstanceOf(BudgetExceededError);
    expectValidStream(events);
    expect(errorEvent(events)).toMatchObject({ code: "budget_exceeded", message: BUDGET_EXCEEDED_MESSAGE });
  });

  it("propagates a BudgetExceededError from a verifier call unchanged", async () => {
    const budget = new BudgetExceededError(0.5, 0.5);
    const provider = scriptedProvider({
      agent: ({ specialist }) => mockToolCallResponse([report(scriptedFinding(specialist, 1)), finish()]),
      verifier: () => Promise.reject(budget),
    });
    const { error, events } = await runExpectingError({ provider });
    expect(error).toBe(budget);
    expectValidStream(events);
    expect(stepIds(events)).toContain(VERIFY_STEP_ID);
    expect(errorEvent(events)).toMatchObject({ code: "budget_exceeded" });
  });

  it("caps findings per run, not per specialist", async () => {
    const provider = scriptedProvider({
      agent: ({ specialist }) =>
        mockToolCallResponse([
          report(scriptedFinding(specialist, 1)),
          report(scriptedFinding(specialist, 2)),
          finish(),
        ]),
    });
    const { outcome, events } = await run({ provider, limits: { maxFindings: 3 } });
    expectValidStream(events);
    expect(outcome.reported.map((finding) => finding.id)).toEqual(["f1", "f2", "f3"]);
    const refused = ofType(events, "tool_result").filter((event) => event.name === "report_finding" && !event.ok);
    expect(refused).toHaveLength(5);
    expect(outcome.verdicts).toHaveLength(3);
  });

  it("shares one file-read budget between every specialist and the verifier", async () => {
    const source = countingSource();
    const provider = scriptedProvider({
      agent: ({ specialist, turn }) =>
        turn === 1
          ? mockToolCallResponse([readFile("src/a.ts"), readFile("src/b.ts"), readFile("src/big.ts")])
          : mockToolCallResponse([report(scriptedFinding(specialist, 1)), finish()]),
    });
    const { outcome, events } = await run({ provider, source, limits: { maxFileReads: 2 } });
    expectValidStream(events);

    // Exactly two distinct files reached the raw source, whoever asked first; every later read was cached or refused.
    expect(source.reads).toHaveLength(2);
    expect(new Set(source.reads)).toEqual(new Set(["src/a.ts", "src/b.ts"]));
    const refused = ofType(events, "tool_result").filter((event) => event.name === "read_file" && !event.ok);
    expect(refused).toHaveLength(4);
    // The verifier could not read the cited file either: no verifier call, every finding kept unverified.
    expect(provider.requests.filter(isVerifierRequest)).toHaveLength(0);
    expect(outcome.verdicts).toHaveLength(4);
    for (const verdict of outcome.verdicts) {
      expect(verdict).toMatchObject({ decision: "kept", reason: REASON_FILE_READ_BUDGET, stage: "verify" });
    }
  });

  it("stops each specialist at its token share and gives the verifier the run's tokens minus actual usage", async () => {
    const limits = { maxTotalTokens: 4_000 };
    const split = splitRunLimits(resolveAgentLimits(limits), SPECIALISTS.length, { sandbox: false });
    expect(split.specialist.maxTotalTokens).toBe(750);
    const turnUsage: TokenUsage = { inputTokens: 300, outputTokens: 100 };
    const provider = scriptedProvider({
      agent: ({ specialist, turn }) =>
        mockToolCallResponse([report(scriptedFinding(specialist, turn))], { usage: turnUsage }),
      verifier: () => verdictResponse("kept", SCRIPTED_KEEP, { usage: { inputTokens: 700, outputTokens: 100 } }),
    });
    const { outcome, events } = await run({ provider, limits });
    expectValidStream(events);

    // 400 tokens per turn: below the 750 share after one turn, over it after two; each loop stops there.
    for (const id of SPECIALIST_IDS) {
      expect(provider.requests.filter((req) => specialistOf(req)?.id === id)).toHaveLength(2);
    }
    expect(outcome.stopReason).toBe("token_limit");
    expect(outcome.reported).toHaveLength(8);

    // Pool = 4,000 - 3,200 actually spent = 800: the calls already in flight may finish it, then no call starts.
    const verifierCalls = provider.requests.filter(isVerifierRequest).length;
    expect(verifierCalls).toBeGreaterThanOrEqual(1);
    expect(verifierCalls).toBeLessThanOrEqual(DEFAULT_VERIFIER_CONCURRENCY);
    const unverified = outcome.verdicts.filter((verdict) => verdict.reason === REASON_TOKENS);
    expect(unverified).toHaveLength(8 - verifierCalls);
    expect(outcome.verdicts.filter((verdict) => verdict.reason === SCRIPTED_KEEP)).toHaveLength(verifierCalls);
    expect(totalTokens(outcome.usage)).toBe(3_200 + 800 * verifierCalls);
    expect(outcome.usage).toEqual(provider.usage);
  });

  it("makes no verifier call when the specialists spent the whole run's tokens", async () => {
    const provider = scriptedProvider({
      agent: ({ specialist, turn }) =>
        mockToolCallResponse([report(scriptedFinding(specialist, turn))], {
          usage: { inputTokens: 900, outputTokens: 100 },
        }),
    });
    const { outcome, events } = await run({ provider, limits: { maxTotalTokens: 4_000 } });
    expectValidStream(events);
    expect(provider.requests).toHaveLength(4);
    expect(outcome.reported).toHaveLength(4);
    expect(outcome.verdicts.map((verdict) => verdict.reason)).toEqual(Array(4).fill(REASON_TOKENS));
    expect(doneEvent(events)).toMatchObject({ findingCount: 4, steps: 4, stopReason: "token_limit" });
  });

  it("ends the specialists at 55% of the wall time and the verifier at 100% (fake clock)", async () => {
    let clock = 0;
    const agentTimes: number[] = [];
    const verifierTimes: number[] = [];
    const provider = scriptedProvider({
      agent: ({ specialist, turn }) => {
        agentTimes.push(clock);
        clock += 5_000;
        return mockToolCallResponse([report(scriptedFinding(specialist, turn))]);
      },
      verifier: () => {
        verifierTimes.push(clock);
        clock += 10_000;
        return verdictResponse("kept", SCRIPTED_KEEP);
      },
    });
    const { outcome, events } = await run({ provider, limits: { maxWallTimeMs: 100_000 }, now: () => clock });
    expectValidStream(events);

    expect(agentTimes.length).toBeGreaterThan(4);
    expect(Math.max(...agentTimes)).toBeLessThan(55_000);
    expect(outcome.stopReason).toBe("time_limit");
    expect(Math.min(...verifierTimes)).toBeGreaterThanOrEqual(55_000);
    expect(Math.max(...verifierTimes)).toBeLessThan(100_000);
    const reasons = outcome.verdicts.map((verdict) => verdict.reason);
    expect(reasons).toContain(SCRIPTED_KEEP);
    expect(reasons).toContain(REASON_TIME);
    expect(reasons.filter((reason) => reason === SCRIPTED_KEEP)).toHaveLength(verifierTimes.length);
  });

  it("emits one error and rethrows the abort when the caller aborts mid-run", async () => {
    const controller = new AbortController();
    const provider = scriptedProvider({
      agent: ({ specialist, turn, signal }) => {
        if (turn === 1) return mockToolCallResponse([readFile("src/a.ts")]);
        const pending = hang(signal);
        if (specialist === "performance") controller.abort();
        return pending;
      },
    });
    const { error, events } = await runExpectingError({ provider, signal: controller.signal });
    expect(error).toBe(controller.signal.reason);
    expect((error as Error).name).toBe("AbortError");
    expectValidStream(events);
    expect(errorEvent(events)).toMatchObject({ code: "internal_error" });
    expect(ofType(events, "done")).toHaveLength(0);
  });

  it("rejects without a source or provider call when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const source = countingSource();
    const provider = scriptedProvider({ agent: () => mockToolCallResponse([finish()]) });
    const { error, events } = await runExpectingError({ provider, source, signal: controller.signal, label: "a/b#1" });
    expect(error).toBe(controller.signal.reason);
    expect(events.map((event) => event.type)).toEqual(["step_started", "error"]);
    expect(source.calls).toEqual([]);
    expect(provider.requests).toHaveLength(0);
  });

  it("emits no merge or verify step when no specialist reports a finding", async () => {
    const provider = scriptedProvider({
      agent: ({ specialist }) => mockToolCallResponse([finish("Nothing found.", 9)], { model: `model-${specialist}` }),
    });
    const { outcome, events } = await run({ provider });
    expectValidStream(events);
    expect(stepIds(events)).toEqual([SOURCE_STEP_ID, ...SPECIALIST_IDS.map((id) => `${id}/step-1`)]);
    expect(ofType(events, "verdict")).toHaveLength(0);
    expect(provider.requests.filter(isVerifierRequest)).toHaveLength(0);
    expect(doneEvent(events)).toMatchObject({
      summary:
        "Simulated multi-agent review: 4 specialists reported 0 findings; 0 merged as duplicates; the verifier kept 0 and dropped 0.",
      overallScore: 9,
      findingCount: 0,
      steps: 4,
      stopReason: "finished",
      model: "model-maintainability",
      mode: "multi-agent",
      sandbox: "off",
    });
    expect(outcome).toMatchObject({ reported: [], verdicts: [], proofs: [], result: { findings: [] } });
  });

  it("uses the verifier's model and labels a non-simulated run without 'Simulated'", async () => {
    const provider = scriptedProvider({
      id: "anthropic",
      simulated: false,
      agent: ({ specialist }) =>
        mockToolCallResponse(
          specialist === "performance" ? [report(scriptedFinding(specialist, 1)), finish()] : [finish()],
          { model: `model-${specialist}` },
        ),
      verifier: () => verdictResponse("dropped", "The excerpt does not show it.", { model: "model-verifier" }),
    });
    const { outcome, events } = await run({ provider, specialists: ["performance", "security"] });
    expectValidStream(events);
    expect(stepIds(events)).toEqual([
      SOURCE_STEP_ID,
      "security/step-1",
      "performance/step-1",
      MERGE_STEP_ID,
      VERIFY_STEP_ID,
    ]);
    expect(doneEvent(events)).toMatchObject({
      summary:
        "Multi-agent review: 2 specialists reported 1 finding; 0 merged as duplicates; the verifier kept 0 and dropped 1.",
      overallScore: 9,
      findingCount: 0,
      provider: "anthropic",
      simulated: false,
      model: "model-verifier",
      steps: 3,
    });
    expect(outcome.result.findings).toEqual([]);
    expect(outcome.verdicts).toEqual([
      { findingId: "f1", decision: "dropped", reason: "The excerpt does not show it.", stage: "verify" },
    ]);
  });

  it("reports the first non-finished stop reason in roster order, not in time order", async () => {
    const provider = scriptedProvider({
      agent: async ({ specialist }) => {
        if (specialist === "correctness") {
          await new Promise((resolve) => setTimeout(resolve, 5));
          return mockToolCallResponse([readFile("src/a.ts")]);
        }
        if (specialist === "performance") return mockTextResponse("Thinking.");
        return mockToolCallResponse([finish()]);
      },
    });
    const { outcome, events } = await run({ provider, limits: { maxSteps: 2 } });
    expectValidStream(events);
    const ends = stepIds(events);
    // performance stopped (no_tool_call) before correctness's last step started.
    expect(ends.indexOf("performance/step-2")).toBeLessThan(ends.indexOf("correctness/step-2"));
    expect(outcome.stopReason).toBe("step_limit");
    expect(doneEvent(events).stopReason).toBe("step_limit");
  });

  it("emits the preset label in the source step before the source answers", async () => {
    const provider = scriptedProvider({ agent: () => mockToolCallResponse([finish()]) });
    const { outcome, events } = await run({ provider, label: "  acme/shop#7  " });
    expect(ofType(events, "step_started")[0]).toMatchObject({ stepId: SOURCE_STEP_ID, label: "Fetching acme/shop#7" });
    expect(outcome.label).toBe("acme/shop");
  });

  it("emits one error and rethrows when the source fails, before any specialist starts", async () => {
    const failing: CodeSource = {
      ...countingSource(),
      info: () => Promise.reject(new SourceError("not_found")),
    };
    const provider = scriptedProvider({ agent: () => mockToolCallResponse([finish()]) });
    const { error, events } = await runExpectingError({ provider, source: failing });
    expect(error).toBeInstanceOf(SourceError);
    expectValidStream(events);
    expect(errorEvent(events)).toMatchObject({ code: "source_not_found" });
    expect(provider.requests).toHaveLength(0);
  });

  it("rejects an empty or unknown specialist list with one input_error and no source or model call", async () => {
    for (const specialists of [[], ["security", "style"]] as unknown as SpecialistId[][]) {
      const source = countingSource();
      const provider = scriptedProvider({ agent: () => mockToolCallResponse([finish()]) });
      const { error, events } = await runExpectingError({ provider, source, specialists });
      expect(error).toBeInstanceOf(InputError);
      expect(events.map((event) => event.type)).toEqual(["error"]);
      expect(errorEvent(events)).toMatchObject({ code: "input_error" });
      expect(source.calls).toEqual([]);
      expect(provider.requests).toHaveLength(0);
    }
  });
});

describe("multi-agent helpers", () => {
  it("resolveSpecialists keeps roster order, drops repeats and defaults to the whole roster", () => {
    expect(resolveSpecialists().map((entry) => entry.id)).toEqual([...SPECIALIST_IDS]);
    expect(resolveSpecialists(null).map((entry) => entry.id)).toEqual([...SPECIALIST_IDS]);
    expect(resolveSpecialists(["maintainability", "security", "maintainability"]).map((entry) => entry.id)).toEqual([
      "security",
      "maintainability",
    ]);
    expect(() => resolveSpecialists([])).toThrow(InputError);
    expect(() => resolveSpecialists(["constructor"])).toThrow(InputError);
  });

  it("multiAgentSummary pluralises and labels simulated runs", () => {
    expect(multiAgentSummary({ simulated: false, specialists: 1, reported: 1, merged: 1, kept: 1, dropped: 0 })).toBe(
      "Multi-agent review: 1 specialist reported 1 finding; 1 merged as a duplicate; the verifier kept 1 and dropped 0.",
    );
    expect(multiAgentSummary({ simulated: true, specialists: 4, reported: 9, merged: 3, kept: 5, dropped: 1 })).toBe(
      "Simulated multi-agent review: 4 specialists reported 9 findings; 3 merged as duplicates; the verifier kept 5 and dropped 1.",
    );
  });

  it("multiAgentStopReason is finished only when every loop finished, else the first other reason", () => {
    expect(multiAgentStopReason([{ stopReason: "finished" }, { stopReason: "finished" }])).toBe("finished");
    expect(
      multiAgentStopReason([{ stopReason: "finished" }, { stopReason: "time_limit" }, { stopReason: "step_limit" }]),
    ).toBe("time_limit");
  });
});
