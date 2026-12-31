/**
 * `reviewTarget` end to end over the recorded GitHub fixtures (P1-T04) with the default, unscripted Mock provider:
 * URL -> target -> GitHub source -> agent run, in either review mode (P4). No network, no keys, no real sandbox (a fake
 * `SandboxProvider` that records calls; the Mock prover declines, so it is never asked to create one).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { getDemoCatalog, getDemoExample } from "../demo/catalog";
import { createDemoSource, DEMO_HEAD_REF, UNKNOWN_DEMO_MESSAGE } from "../demo/source";
import { InputError, SourceError } from "../errors";
import { REVIEW_MODES, RunEventSchema, type RunEvent, type RunEventOf } from "../events";
import notFoundJson from "../github/__fixtures__/not-found.json";
import prJson from "../github/__fixtures__/pr-1.json";
import repoJson from "../github/__fixtures__/repo.json";
import { createFixtureFetch, fixtureRequestKey, type GitHubFixture } from "../github/fixtures";
import { GITHUB_URL_ERROR_MESSAGE, MAX_GITHUB_URL_LENGTH } from "../github/url";
import { createMockProvider, MOCK_MODEL } from "../llm/mock";
import { MOCK_SUMMARY_PREFIX } from "../llm/mock-agent";
import { MOCK_PROVER_DECLINE_REASON } from "../llm/mock-verify";
import type { ChatRequest, LLMProvider } from "../llm/types";
import { SANDBOX_PLAN_FORMAT } from "../sandbox/protocol";
import type { SandboxCreateOptions, SandboxProvider } from "../sandbox/types";
import { cachedSource } from "../source/cache";
import { createSourceForTarget } from "../source/resolve";
import type { ReviewedSource } from "../source/reviewed";
import type { CodeSource, ReviewTarget } from "../source/types";
import {
  DEFAULT_REVIEW_MODE,
  INVALID_REVIEW_MODE_MESSAGE,
  parseReviewMode,
  parseReviewTargetInput,
  reviewSource,
  type ReviewSourceOptions,
  type ReviewSourceOutcome,
  reviewTarget,
  ReviewTargetInputSchema,
  type ReviewTargetOptions,
  type ReviewTargetOutcome,
} from "./review-target";
import { SPECIALIST_IDS, SPECIALISTS, type SpecialistId } from "./specialists";
import { FINDING_VERDICT_FORMAT } from "./verify-protocol";

const PR_FIXTURE = prJson as GitHubFixture;
const REPO_FIXTURE = repoJson as GitHubFixture;
const NOT_FOUND_FIXTURE = notFoundJson as GitHubFixture;
const ALL_FIXTURES = [PR_FIXTURE, REPO_FIXTURE, NOT_FOUND_FIXTURE];

const OWNER = "lawry98";
const REPO = "codereview-ai";
const HEAD_SHA = "a9c2f7f811d69645b124b4553b378d1f93051f39";
const PR_URL = `https://github.com/${OWNER}/${REPO}/pull/1`;
const REPO_URL = `https://github.com/${OWNER}/${REPO}/tree/${HEAD_SHA}`;
const MISSING_PR_URL = `https://github.com/${OWNER}/${REPO}/pull/999999`;
const TOKEN = "ghp_TEST_TOKEN_never_leak_7c1e2d";
const DEMO_SLUG = "ts-sql-injection";
const BOTH_MESSAGE = "Send either a GitHub URL or a demo example, not both.";
const NO_TOKEN = { github: { token: null } };

const PR_FILES = (
  PR_FIXTURE.entries.find((entry) => entry.path === `/repos/${OWNER}/${REPO}/pulls/1/files?page=1&per_page=100`)
    ?.body as Array<{ filename: string }>
).map((file) => file.filename);
const REPO_TREE = (
  REPO_FIXTURE.entries.find((entry) => entry.path.startsWith(`/repos/${OWNER}/${REPO}/git/trees/`))?.body as {
    tree: Array<{ path: string; type: string }>;
  }
).tree
  .filter((entry) => entry.type === "blob")
  .map((entry) => entry.path);

interface Run {
  outcome: ReviewTargetOutcome;
  events: RunEvent[];
}

async function run(input: unknown, options: Partial<ReviewTargetOptions> = {}): Promise<Run> {
  const events: RunEvent[] = [];
  const outcome = await reviewTarget(input, {
    provider: createMockProvider(),
    config: NO_TOKEN,
    fetch: createFixtureFetch(ALL_FIXTURES),
    emit: (event) => events.push(event),
    ...options,
  });
  return { outcome, events };
}

/** Runs `input` expecting a rejection; returns the error and the events emitted before it. */
async function runFailing(input: unknown, options: Partial<ReviewTargetOptions> = {}) {
  const events: RunEvent[] = [];
  const error = await reviewTarget(input, {
    provider: createMockProvider(),
    config: NO_TOKEN,
    fetch: createFixtureFetch(ALL_FIXTURES),
    emit: (event) => events.push(event),
    ...options,
  }).then(
    () => {
      throw new Error("expected reviewTarget to reject");
    },
    (reason: unknown) => reason,
  );
  return { error, events };
}

function ofType<T extends RunEvent["type"]>(events: readonly RunEvent[], type: T): RunEventOf<T>[] {
  return events.filter((event): event is RunEventOf<T> => event.type === type);
}

/** Wraps `provider`, keeping a JSON copy of every request taken when it is sent (histories grow in place later). */
function capturingProvider(provider: LLMProvider): { provider: LLMProvider; requests: string[] } {
  const requests: string[] = [];
  return {
    requests,
    provider: {
      id: provider.id,
      model: provider.model,
      simulated: provider.simulated,
      chat: (req, opts) => {
        requests.push(JSON.stringify(req));
        return provider.chat(req, opts);
      },
      stream: (req, opts) => {
        requests.push(JSON.stringify(req));
        return provider.stream(req, opts);
      },
    },
  };
}

/**
 * A fake `SandboxProvider` that records `create` calls and never starts anything. With the Mock prover (which always
 * declines) nothing may ever call `create`: a call means a test or a sandbox output would be fabricated.
 */
function recordingSandbox(
  kind: SandboxProvider["kind"] = "docker",
): SandboxProvider & { creates: SandboxCreateOptions[] } {
  const creates: SandboxCreateOptions[] = [];
  return {
    kind,
    creates,
    async create(options) {
      creates.push(options);
      throw new Error("fake sandbox: create must not be called with the Mock prover");
    },
  };
}

/** Who sent a captured request: a specialist (by its focus), the verifier or the prover (by response format). */
function requestSender(json: string): SpecialistId | "verifier" | "prover" | null {
  const req = JSON.parse(json) as ChatRequest;
  if (req.responseFormat?.name === FINDING_VERDICT_FORMAT) return "verifier";
  if (req.responseFormat?.name === SANDBOX_PLAN_FORMAT) return "prover";
  return SPECIALISTS.find((specialist) => req.system?.includes(specialist.focus))?.id ?? null;
}

/** The stream without fields that differ between identical runs: timestamps, run id and wall-clock duration. */
function comparable(events: readonly RunEvent[]): unknown[] {
  return events.map((event) => {
    const normalised = { ...event, ts: "", runId: "" };
    return normalised.type === "done" ? { ...normalised, durationMs: 0 } : normalised;
  });
}

function expectWellFormedSimulatedRun({ outcome, events }: Run, label: string): RunEventOf<"done"> {
  for (const event of events) expect(RunEventSchema.safeParse(event).success).toBe(true);
  expect(events.map((event) => event.seq)).toEqual(events.map((_, index) => index));
  expect(new Set(events.map((event) => event.runId))).toEqual(new Set([outcome.runId]));
  expect(events.filter((event) => event.type === "done" || event.type === "error")).toHaveLength(1);
  expect(events[0]).toMatchObject({ type: "step_started", stepId: "source", label: `Fetching ${label}` });

  const done = events.at(-1);
  if (done?.type !== "done") throw new Error(`expected a done event, got ${done?.type}`);
  expect(done).toMatchObject({ simulated: true, provider: "mock", model: MOCK_MODEL, stopReason: "finished" });
  expect(done.summary.startsWith(MOCK_SUMMARY_PREFIX)).toBe(true);
  expect(outcome).toMatchObject({ simulated: true, provider: "mock", stopReason: "finished", label });
  expect(outcome.result.summary).toBe(done.summary);
  expect(ofType(events, "finding").map((event) => event.finding)).toEqual(outcome.result.findings);
  expect(done.findingCount).toBe(outcome.result.findings.length);
  return done;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("ReviewTargetInputSchema", () => {
  it("accepts a trimmed URL and rejects missing, blank and oversized ones", () => {
    expect(ReviewTargetInputSchema.parse({ url: `  ${PR_URL}  ` })).toEqual({ url: PR_URL });
    for (const bad of [null, "x", {}, { url: 1 }, { url: "   " }, { url: "a".repeat(MAX_GITHUB_URL_LENGTH + 1) }]) {
      expect(ReviewTargetInputSchema.safeParse(bad).success).toBe(false);
    }
  });

  it("accepts a trimmed demo slug, strips other keys and rejects both fields or a blank demo", () => {
    expect(ReviewTargetInputSchema.parse({ demo: ` ${DEMO_SLUG} `, extra: 1 })).toEqual({ demo: DEMO_SLUG });
    expect(ReviewTargetInputSchema.parse({ url: PR_URL, extra: 1 })).toEqual({ url: PR_URL });

    const both = ReviewTargetInputSchema.safeParse({ url: PR_URL, demo: DEMO_SLUG });
    expect(both.success).toBe(false);
    expect(both.error?.issues[0]?.message).toBe(BOTH_MESSAGE);
    for (const bad of [{ demo: "" }, { demo: "   " }, { demo: 1 }, { demo: null }, { url: undefined }]) {
      expect(ReviewTargetInputSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("parseReviewTargetInput", () => {
  it("parses GitHub URLs exactly like parseGitHubUrl and demo slugs into demo targets", () => {
    expect(parseReviewTargetInput({ url: PR_URL })).toEqual({ kind: "github_pr", owner: OWNER, repo: REPO, number: 1 });
    expect(parseReviewTargetInput({ url: REPO_URL })).toEqual({
      kind: "github_repo",
      owner: OWNER,
      repo: REPO,
      ref: HEAD_SHA,
    });
    expect(parseReviewTargetInput({ demo: DEMO_SLUG })).toEqual({ kind: "demo", slug: DEMO_SLUG });
  });

  it.each([
    ["an unknown slug", { demo: "no-such-example" }, UNKNOWN_DEMO_MESSAGE],
    ["a traversal slug", { demo: "../x" }, "Invalid demo slug"],
    ["an uppercase slug", { demo: "TS-SQL-INJECTION" }, "Invalid demo slug"],
    ["a double hyphen", { demo: "ts--sql" }, "Invalid demo slug"],
    ["an overlong slug", { demo: "a".repeat(65) }, "Demo slug must be at most 64 characters"],
    ["both fields", { url: PR_URL, demo: DEMO_SLUG }, BOTH_MESSAGE],
    ["neither field", {}, "Enter a GitHub pull request or repository URL."],
    ["a blank demo", { demo: "  " }, "Choose a demo example."],
  ])("rejects %s with InputError and never echoes the input", (_name, input, message) => {
    let error: unknown = null;
    try {
      parseReviewTargetInput(input);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(InputError);
    const inputError = error as InputError;
    expect(inputError.message).toBe(message);
    expect(inputError.issues.length).toBeGreaterThan(0);
    const slug = (input as { demo?: string }).demo?.trim();
    if (slug) expect(JSON.stringify([inputError.message, inputError.issues])).not.toContain(slug);
  });
});

describe("reviewTarget with the default Mock provider (recorded GitHub fixtures)", () => {
  it("reviews PR #1 end to end: valid events, simulated, finished, findings on the PR's files", async () => {
    const result = await run({ url: PR_URL });
    const { outcome, events } = result;
    expectWellFormedSimulatedRun(result, `${OWNER}/${REPO}#1`);

    expect(outcome.target).toEqual({ kind: "github_pr", owner: OWNER, repo: REPO, number: 1 });
    const calls = ofType(events, "tool_call");
    expect(calls[0]?.name).toBe("get_pr_diff");
    expect(calls.at(-1)?.name).toBe("finish");
    for (const finding of outcome.result.findings) expect(PR_FILES).toContain(finding.file);
    for (const call of calls.filter((c) => c.name === "read_file")) {
      expect(PR_FILES).toContain((call.input as { path: string }).path);
    }
  });

  it("gives identical runs for the same URL apart from runId, ts and durationMs", async () => {
    const first = await run({ url: PR_URL });
    const second = await run({ url: PR_URL });
    expect(second.outcome.runId).not.toBe(first.outcome.runId);
    expect(comparable(second.events)).toEqual(comparable(first.events));
    expect({ ...second.outcome, runId: "", durationMs: 0 }).toEqual({ ...first.outcome, runId: "", durationMs: 0 });
  });

  it("reviews a repository URL end to end through the list_files flow", async () => {
    const result = await run({ url: REPO_URL });
    const { outcome, events } = result;
    expectWellFormedSimulatedRun(result, `${OWNER}/${REPO}@${HEAD_SHA}`);

    expect(outcome.target).toEqual({ kind: "github_repo", owner: OWNER, repo: REPO, ref: HEAD_SHA });
    const calls = ofType(events, "tool_call");
    expect(calls.map((call) => call.name)).not.toContain("get_pr_diff");
    expect(calls[0]).toMatchObject({ name: "list_files", input: { path: null } });
    expect(calls.at(-1)?.name).toBe("finish");
    // The first listed paths with a known language, read successfully from the recorded contents.
    const reads = calls.filter((call) => call.name === "read_file");
    expect(reads.map((call) => (call.input as { path: string }).path)).toEqual([
      "eslint.config.mjs",
      "next.config.ts",
      "postcss.config.mjs",
    ]);
    const readResults = ofType(events, "tool_result").filter((result) => result.name === "read_file");
    expect(readResults.map((result) => result.ok)).toEqual([true, true, true]);
    for (const finding of outcome.result.findings) expect(REPO_TREE).toContain(finding.file);
  });

  it("uses the caller's run id, limits and file-size limit", async () => {
    const { outcome, events } = await run({ url: PR_URL }, { runId: "run-fixed", limits: { maxSteps: 1 } });
    expect(outcome.runId).toBe("run-fixed");
    expect(events.every((event) => event.runId === "run-fixed")).toBe(true);
    expect(outcome.stopReason).toBe("step_limit");
    expect(events.at(-1)).toMatchObject({ type: "done", stopReason: "step_limit" });

    // Both changed TypeScript files are larger than 100 bytes, so the source refuses them before any content request.
    const small = await run({ url: PR_URL }, { limits: { maxFileBytes: 100 } });
    const readResults = ofType(small.events, "tool_result").filter((result) => result.name === "read_file");
    expect(readResults.length).toBeGreaterThan(0);
    expect(readResults.every((result) => !result.ok)).toBe(true);
    expect(small.outcome.stopReason).toBe("finished");
  });
});

describe("reviewTarget with a demo example (bundled catalog, Mock provider)", () => {
  const example = getDemoExample(DEMO_SLUG);
  if (example === null) throw new Error(`missing example ${DEMO_SLUG}`);
  const headFiles = Object.keys(example.files);

  it("reviews the demo like a PR: valid events, get_pr_diff, findings on head files, simulated", async () => {
    const fetchSpy = vi.fn(createFixtureFetch(ALL_FIXTURES));
    const result = await run({ demo: DEMO_SLUG }, { fetch: fetchSpy });
    const { outcome, events } = result;
    const done = expectWellFormedSimulatedRun(result, `demo/${DEMO_SLUG}`);

    expect(done.simulated).toBe(true);
    expect(outcome.target).toEqual({ kind: "demo", slug: DEMO_SLUG });
    const calls = ofType(events, "tool_call");
    expect(calls[0]?.name).toBe("get_pr_diff");
    expect(calls.at(-1)?.name).toBe("finish");
    expect(outcome.result.findings.length).toBeGreaterThan(0);
    for (const finding of outcome.result.findings) expect(headFiles).toContain(finding.file);
    for (const call of calls.filter((c) => c.name === "read_file")) {
      expect(headFiles).toContain((call.input as { path: string }).path);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("needs only a provider: no config, token, fetch or network", async () => {
    const events: RunEvent[] = [];
    const outcome = await reviewTarget({ demo: DEMO_SLUG }, {
      provider: createMockProvider(),
      emit: (event) => events.push(event),
    });
    for (const event of events) expect(RunEventSchema.safeParse(event).success).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "done", simulated: true, stopReason: "finished" });
    expect(outcome.label).toBe(`demo/${DEMO_SLUG}`);
  });

  it("is deterministic for the same example apart from runId, ts and durationMs", async () => {
    const first = await run({ demo: DEMO_SLUG });
    const second = await run({ demo: DEMO_SLUG });
    expect(comparable(second.events)).toEqual(comparable(first.events));
  });

  it("ends every catalog example with done; no request, event or outcome carries its answer key or slug", async () => {
    const examples = getDemoCatalog().examples;
    expect(examples.length).toBeGreaterThan(0);
    // The guard must cover neutral-zone reasons too (js-jwt-decode has one).
    expect(examples.some(({ answerKey }) => (answerKey.neutral ?? []).length > 0)).toBe(true);
    for (const { slug, answerKey } of examples) {
      const captured = capturingProvider(createMockProvider());
      const { outcome, events } = await run({ demo: slug }, { provider: captured.provider });

      expect(events.at(-1)?.type, slug).toBe("done");
      expect(events.filter((event) => event.type === "error"), slug).toEqual([]);
      expect(captured.requests.length, slug).toBeGreaterThan(0);
      // The opening turn is the example's PR, offered with its diff (get_pr_diff), not the display label.
      expect(captured.requests[0], slug).toContain("get_pr_diff");
      for (const request of captured.requests) {
        // Eval bias: the slug names the planted bug, so nothing sent to a model may contain it.
        expect(request.includes(slug), `${slug}: slug in a provider request`).toBe(false);
        expect(request.includes(DEMO_HEAD_REF), `${slug}: ref in a provider request`).toBe(false);
        for (const bug of answerKey.bugs) {
          expect(request.includes(bug.explanation), `${slug}/${bug.id}: explanation in a request`).toBe(false);
        }
        for (const zone of answerKey.neutral ?? []) {
          expect(request.includes(zone.reason), `${slug}/${zone.id}: neutral reason in a request`).toBe(false);
        }
      }
      const surfaced = JSON.stringify([events, { ...outcome, target: null, label: null }]);
      for (const bug of answerKey.bugs) {
        expect(surfaced.includes(bug.explanation), `${slug}/${bug.id}: explanation in events`).toBe(false);
      }
      for (const zone of answerKey.neutral ?? []) {
        expect(surfaced.includes(zone.reason), `${slug}/${zone.id}: neutral reason in events`).toBe(false);
      }
    }
  });

  it("multi-agent with a sandbox: no specialist, verifier or prover request carries the slug, gallery text or answer key", async () => {
    const examples = getDemoCatalog().examples;
    const senders = new Set<string>();
    let verifierRequests = 0;
    let proverRequests = 0;
    for (const example of examples) {
      const { slug, answerKey } = example;
      const captured = capturingProvider(createMockProvider());
      const sandbox = recordingSandbox();
      const { outcome, events } = await run(
        { demo: slug },
        { provider: captured.provider, mode: "multi-agent", sandbox },
      );

      expect(events.filter((event) => event.type === "error"), slug).toEqual([]);
      expect(events.at(-1), slug).toMatchObject({ type: "done", mode: "multi-agent", sandbox: "docker" });
      expect(outcome.mode, slug).toBe("multi-agent");
      // The Mock prover declines every candidate: no sandbox is created and no test output exists anywhere.
      expect(sandbox.creates, slug).toEqual([]);
      expect(events.filter((event) => event.type === "sandbox_result"), slug).toEqual([]);
      if (outcome.mode === "multi-agent") {
        for (const proof of outcome.proofs) {
          expect(proof, slug).toMatchObject({ status: "not_testable", reason: MOCK_PROVER_DECLINE_REASON });
        }
      }

      // Every model-facing text (specialist focus prompts, verifier and prover requests) is core text plus fenced
      // run data: the slug, gallery title/summary, head ref and answer key (bugs, neutral zones) never reach it.
      const forbidden: Array<[string, string]> = [
        ["slug", slug],
        ["gallery title", example.title],
        ["gallery summary", example.summary],
        ["head ref", DEMO_HEAD_REF],
        ...answerKey.bugs.flatMap((bug): Array<[string, string]> => [
          [`${bug.id} title`, bug.title],
          [`${bug.id} explanation`, bug.explanation],
        ]),
        ...(answerKey.neutral ?? []).map((zone): [string, string] => [`${zone.id} reason`, zone.reason]),
      ];
      for (const request of captured.requests) {
        const sender = requestSender(request);
        expect(sender, `${slug}: request from an unknown sender`).not.toBeNull();
        senders.add(sender ?? "");
        if (sender === "verifier") verifierRequests += 1;
        if (sender === "prover") proverRequests += 1;
        for (const [what, phrase] of forbidden) {
          // JSON-escaped, as the phrase would appear inside any string of the serialised request.
          const escaped = JSON.stringify(phrase).slice(1, -1);
          expect(request.includes(escaped), `${slug}: ${what} in a ${sender} request`).toBe(false);
        }
      }
      const surfaced = JSON.stringify([events, { ...outcome, target: null, label: null }]);
      for (const bug of answerKey.bugs) {
        expect(surfaced.includes(bug.explanation), `${slug}/${bug.id}: explanation in events`).toBe(false);
      }
      for (const zone of answerKey.neutral ?? []) {
        expect(surfaced.includes(zone.reason), `${slug}/${zone.id}: neutral reason in events`).toBe(false);
      }
    }
    // The guard covered every kind of model request: all four focus prompts, the verifier and the prover.
    expect(senders).toEqual(new Set([...SPECIALIST_IDS, "verifier", "prover"]));
    expect(verifierRequests).toBeGreaterThan(0);
    expect(proverRequests).toBeGreaterThanOrEqual(1);
  });

  it.each([
    ["an unknown slug", { demo: "no-such-example" }, UNKNOWN_DEMO_MESSAGE],
    ["a bad slug", { demo: "../etc/passwd" }, "Invalid demo slug"],
    ["both fields", { url: PR_URL, demo: DEMO_SLUG }, BOTH_MESSAGE],
  ])("rejects %s with InputError and exactly one error event", async (_name, input, message) => {
    const fetchSpy = vi.fn(createFixtureFetch(ALL_FIXTURES));
    const captured = capturingProvider(createMockProvider());
    const { error, events } = await runFailing(input, {
      runId: "run-demo-bad",
      fetch: fetchSpy,
      provider: captured.provider,
    });

    expect(error).toBeInstanceOf(InputError);
    expect((error as InputError).message).toBe(message);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "error",
      code: "input_error",
      message,
      retryable: false,
      runId: "run-demo-bad",
      seq: 0,
    });
    expect(RunEventSchema.safeParse(events[0]).success).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(captured.requests).toEqual([]);
  });
});

describe("reviewTarget review modes", () => {
  it("parseReviewMode defaults to single-agent and rejects anything that is not a review mode", () => {
    expect(DEFAULT_REVIEW_MODE).toBe("single-agent");
    expect(parseReviewMode(undefined)).toBe("single-agent");
    expect(parseReviewMode(null)).toBe("single-agent");
    for (const mode of REVIEW_MODES) expect(parseReviewMode(mode)).toBe(mode);
    for (const bad of ["", "multi", "Multi-Agent", " multi-agent", 1, true, {}, ["multi-agent"]]) {
      expect(() => parseReviewMode(bad)).toThrow(InputError);
    }
    try {
      parseReviewMode("<b>nope</b>");
    } catch (error) {
      expect((error as InputError).message).toBe(INVALID_REVIEW_MODE_MESSAGE);
      expect((error as InputError).issues).toEqual([`mode: ${INVALID_REVIEW_MODE_MESSAGE}`]);
      expect(JSON.stringify(error)).not.toContain("nope");
    }
  });

  it("defaults to single-agent: the same stream with no mode, null or single-agent, and ignores a sandbox", async () => {
    const baseline = await run({ demo: DEMO_SLUG });
    const done = expectWellFormedSimulatedRun(baseline, `demo/${DEMO_SLUG}`);
    expect(done).not.toHaveProperty("mode");
    expect(done).not.toHaveProperty("sandbox");
    expect(baseline.outcome).not.toHaveProperty("mode");
    expect(ofType(baseline.events, "verdict")).toEqual([]);

    const sandbox = recordingSandbox();
    for (const options of [
      { mode: null },
      { mode: "single-agent" as const },
      { mode: "single-agent" as const, sandbox },
      { sandbox },
    ]) {
      const other = await run({ demo: DEMO_SLUG }, options);
      expect(comparable(other.events)).toEqual(comparable(baseline.events));
      expect({ ...other.outcome, runId: "", durationMs: 0 }).toEqual({
        ...baseline.outcome,
        runId: "",
        durationMs: 0,
      });
    }
    expect(sandbox.creates).toEqual([]);
  });

  it("runs multi-agent with the same display label, run id and limits", async () => {
    const result = await run(
      { demo: DEMO_SLUG },
      { mode: "multi-agent", runId: "run-multi", limits: { maxSteps: 1 } },
    );
    const { outcome, events } = result;
    for (const event of events) expect(RunEventSchema.safeParse(event).success).toBe(true);
    expect(events.every((event) => event.runId === "run-multi")).toBe(true);
    expect(events.filter((event) => event.type === "done" || event.type === "error")).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "step_started", stepId: "source", label: `Fetching demo/${DEMO_SLUG}` });

    // Four specialist lanes, each stopped by the per-loop step limit after one turn.
    const agentSteps = ofType(events, "step_started").filter((step) => step.agent !== undefined);
    expect(agentSteps.map((step) => step.stepId)).toEqual(SPECIALIST_IDS.map((id) => `${id}/step-1`));
    const done = events.at(-1);
    expect(done).toMatchObject({
      type: "done",
      mode: "multi-agent",
      sandbox: "off",
      simulated: true,
      stopReason: "step_limit",
    });
    expect(outcome).toMatchObject({
      runId: "run-multi",
      label: `demo/${DEMO_SLUG}`,
      target: { kind: "demo", slug: DEMO_SLUG },
      mode: "multi-agent",
      sandbox: "off",
      proofs: [],
      stopReason: "step_limit",
    });
    if (outcome.mode !== "multi-agent") throw new Error("expected a multi-agent outcome");
    expect(outcome.verdicts).toHaveLength(outcome.reported.length);
  });

  it("runs multi-agent on a GitHub PR and passes the injected sandbox through (done.sandbox is its kind)", async () => {
    const sandbox = recordingSandbox("vercel");
    const result = await run({ url: PR_URL }, { mode: "multi-agent", sandbox });
    const { outcome, events } = result;
    expect(events[0]).toMatchObject({ type: "step_started", label: `Fetching ${OWNER}/${REPO}#1` });
    expect(events.at(-1)).toMatchObject({ type: "done", mode: "multi-agent", sandbox: "vercel", simulated: true });
    expect(outcome).toMatchObject({
      label: `${OWNER}/${REPO}#1`,
      target: { kind: "github_pr", owner: OWNER, repo: REPO, number: 1 },
      mode: "multi-agent",
      sandbox: "vercel",
    });
    expect(sandbox.creates).toEqual([]);
  });

  it.each([
    ["an unknown string", "multi"],
    ["a blank string", ""],
    ["a number", 2],
    ["an object", { mode: "multi-agent" }],
  ])("rejects %s as mode with InputError and one error event before any source is built", async (_name, mode) => {
    for (const input of [{ url: PR_URL }, { demo: DEMO_SLUG }]) {
      const fetchSpy = vi.fn(createFixtureFetch(ALL_FIXTURES));
      const captured = capturingProvider(createMockProvider());
      const sandbox = recordingSandbox();
      // Building a GitHub source reads `config.github`: no read means no source was built.
      let configReads = 0;
      const config = {
        get github() {
          configReads += 1;
          return { token: null };
        },
      };
      const { error, events } = await runFailing(input, {
        runId: "run-bad-mode",
        fetch: fetchSpy,
        provider: captured.provider,
        config,
        mode: mode as ReviewTargetOptions["mode"],
        sandbox,
      });

      expect(error).toBeInstanceOf(InputError);
      expect((error as InputError).message).toBe(INVALID_REVIEW_MODE_MESSAGE);
      expect((error as InputError).issues).toEqual([`mode: ${INVALID_REVIEW_MODE_MESSAGE}`]);
      expect(events).toEqual([
        expect.objectContaining({
          type: "error",
          code: "input_error",
          message: INVALID_REVIEW_MODE_MESSAGE,
          retryable: false,
          runId: "run-bad-mode",
          seq: 0,
        }),
      ]);
      expect(configReads).toBe(0);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(captured.requests).toEqual([]);
      expect(sandbox.creates).toEqual([]);
    }
  });
});

describe("reviewTarget input errors", () => {
  it.each([
    ["a non-GitHub host", { url: "https://gitlab.com/lawry98/codereview-ai" }, GITHUB_URL_ERROR_MESSAGE],
    ["a GitHub page that is not a PR or repository", { url: "https://github.com/settings/profile" }, null],
    ["a missing url", {}, "Enter a GitHub pull request or repository URL."],
    ["a blank url", { url: "   " }, "Enter a GitHub pull request or repository URL."],
    ["a non-object body", "https://github.com/lawry98/codereview-ai", "Enter a GitHub pull request or repository URL."],
    ["an oversized url", { url: `https://github.com/${"a".repeat(MAX_GITHUB_URL_LENGTH)}` }, null],
  ])("rejects %s with InputError and emits exactly one error event", async (_name, input, message) => {
    const fetchSpy = vi.fn(createFixtureFetch(ALL_FIXTURES));
    const { error, events } = await runFailing(input, { runId: "run-bad", fetch: fetchSpy });

    expect(error).toBeInstanceOf(InputError);
    const inputError = error as InputError;
    expect(inputError.issues.length).toBeGreaterThan(0);
    if (message !== null) expect(inputError.message).toBe(message);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "error",
      code: "input_error",
      message: inputError.message,
      retryable: false,
      runId: "run-bad",
      seq: 0,
    });
    expect(RunEventSchema.safeParse(events[0]).success).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects without emitting when no sink is given, and a throwing sink cannot replace the error", async () => {
    await expect(
      reviewTarget({ url: "nope" }, { provider: createMockProvider(), config: NO_TOKEN }),
    ).rejects.toBeInstanceOf(InputError);
    await expect(
      reviewTarget(
        { url: "nope" },
        {
          provider: createMockProvider(),
          config: NO_TOKEN,
          emit: () => {
            throw new Error("sink closed");
          },
        },
      ),
    ).rejects.toBeInstanceOf(InputError);
  });
});

describe("reviewTarget source errors", () => {
  it("maps the recorded 404 to a source_not_found error event and rethrows the SourceError", async () => {
    const { error, events } = await runFailing({ url: MISSING_PR_URL });

    expect(error).toBeInstanceOf(SourceError);
    expect((error as SourceError).kind).toBe("not_found");
    for (const event of events) expect(RunEventSchema.safeParse(event).success).toBe(true);
    expect(events.map((event) => event.type)).toEqual(["step_started", "error"]);
    expect(events[0]).toMatchObject({ stepId: "source", label: `Fetching ${OWNER}/${REPO}#999999` });
    expect(events[1]).toMatchObject({ type: "error", code: "source_not_found", retryable: false });
  });
});

describe("reviewTarget GitHub token handling", () => {
  /** A fixture fetch that records the authorization header of every request. */
  function authRecordingFetch() {
    const replay = createFixtureFetch(ALL_FIXTURES);
    const seen: Array<string | null> = [];
    const fetchImpl: typeof fetch = (input, init) => {
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      seen.push(headers.get("authorization"));
      return replay(input, init);
    };
    return { fetch: fetchImpl, seen };
  }

  it("sends config.github.token to GitHub and never puts it in an event or the outcome", async () => {
    const recorder = authRecordingFetch();
    const { outcome, events } = await run(
      { url: PR_URL },
      { config: { github: { token: TOKEN } }, fetch: recorder.fetch },
    );

    expect(recorder.seen.length).toBeGreaterThan(0);
    for (const header of recorder.seen) expect(header).toContain(TOKEN);
    expect(outcome.stopReason).toBe("finished");
    expect(JSON.stringify(events)).not.toContain(TOKEN);
    expect(JSON.stringify(outcome)).not.toContain(TOKEN);
  });

  it("keeps the token out of error events too", async () => {
    const recorder = authRecordingFetch();
    const { events } = await runFailing(
      { url: MISSING_PR_URL },
      { config: { github: { token: TOKEN } }, fetch: recorder.fetch },
    );
    expect(recorder.seen).toEqual([expect.stringContaining(TOKEN)]);
    expect(events.at(-1)).toMatchObject({ type: "error", code: "source_not_found" });
    expect(JSON.stringify(events)).not.toContain(TOKEN);
  });

  it("sends no authorization header without a token", async () => {
    const recorder = authRecordingFetch();
    await run({ url: PR_URL }, { fetch: recorder.fetch });
    expect(recorder.seen.length).toBeGreaterThan(0);
    expect(recorder.seen.every((header) => header === null)).toBe(true);
  });

  it("reads GITHUB_TOKEN from the environment when no config is passed", async () => {
    vi.stubEnv("AI_PROVIDER", "mock");
    vi.stubEnv("GITHUB_TOKEN", TOKEN);
    const recorder = authRecordingFetch();
    const { outcome } = await run({ url: PR_URL }, { config: undefined, fetch: recorder.fetch });
    expect(outcome.stopReason).toBe("finished");
    expect(recorder.seen.every((header) => header?.includes(TOKEN))).toBe(true);
  });
});

/** The recorded fixtures with `fields` in every description of the repository. */
function withRepository(fields: object): GitHubFixture[] {
  return structuredClone(ALL_FIXTURES).map((fixture) => {
    for (const entry of fixture.entries) {
      const body = entry.body as { base?: { repo?: object }; private?: boolean } | undefined;
      if (body?.base?.repo) Object.assign(body.base.repo, fields);
      else if (entry.path === `/repos/${OWNER}/${REPO}` && body) Object.assign(body, fields);
    }
    return fixture;
  });
}

const PRIVATE = { private: true, visibility: "private" };

describe("reviewTarget onSource", () => {
  it("gets the commit, the title and the diff once: after the source step, before the first model call", async () => {
    const order: string[] = [];
    const sources: ReviewedSource[] = [];
    for (const mode of REVIEW_MODES) {
      order.length = 0;
      sources.length = 0;
      const mock = createMockProvider();
      await run(
        { url: PR_URL },
        {
          mode,
          emit: (event) => order.push(event.type),
          provider: { ...mock, chat: (request, options) => (order.push("model"), mock.chat(request, options)) },
          onSource: (source) => {
            order.push("source");
            sources.push(source);
          },
        },
      );
      expect(order.slice(0, 2)).toEqual(["step_started", "source"]);
      expect(order.indexOf("model")).toBeGreaterThan(1);
      expect(sources).toHaveLength(1);
      expect(sources[0]).toMatchObject({
        headSha: HEAD_SHA,
        title: "Move to claude-opus-5-5 so reviews work again",
        moreFiles: false,
      });
      expect(sources[0].files.map((file) => file.path)).toEqual(PR_FILES);
      for (const file of sources[0].files) expect(file.patch).toMatch(/^@@ /);
    }
  });

  it("gets only the commit of a repository, and nothing for a demo", async () => {
    const onSource = vi.fn();
    await run({ url: REPO_URL }, { onSource });
    expect(onSource.mock.calls).toEqual([[{ headSha: HEAD_SHA, title: null, files: [], moreFiles: false }]]);
    onSource.mockClear();
    await run({ demo: DEMO_SLUG }, { onSource });
    expect(onSource).not.toHaveBeenCalled();
  });

  it("changes nothing in the run: the events hold no patch, and what it throws is ignored", async () => {
    const plain = await run({ url: PR_URL });
    let patch: string | null = null;
    const observed = await run(
      { url: PR_URL },
      {
        onSource: (source) => {
          patch = source.files[0].patch;
          throw new Error("no room");
        },
      },
    );
    expect(comparable(observed.events)).toEqual(comparable(plain.events));
    expect(patch).toMatch(/^@@ /);
    for (const line of (patch ?? "").split("\n").filter((text) => /^[+-].{20,}/.test(text))) {
      expect(JSON.stringify(observed.events)).not.toContain(JSON.stringify(line).slice(1, -1));
    }
  });

  it("never gets a private repository, which is reviewed as before without publicOnly", async () => {
    for (const url of [PR_URL, REPO_URL]) {
      for (const fields of [PRIVATE, { private: true, visibility: "internal" }]) {
        const onSource = vi.fn();
        const result = await run({ url }, { fetch: createFixtureFetch(withRepository(fields)), onSource });
        expect(result.events.at(-1)?.type).toBe("done");
        expect(onSource).not.toHaveBeenCalled();
        expect(comparable(result.events)).toEqual(comparable((await run({ url })).events));
      }
    }
  });
});

describe("reviewTarget publicOnly", () => {
  it("ends a private pull request and repository like a missing one, after one request and without a model call", async () => {
    const chat = vi.fn();
    const failing = async (url: string, fixtures: GitHubFixture[]) => {
      const requests: string[] = [];
      const answer = createFixtureFetch(fixtures);
      const onSource = vi.fn();
      const { error, events } = await runFailing(
        { url },
        {
          publicOnly: true,
          onSource,
          config: { github: { token: TOKEN } },
          provider: { ...createMockProvider(), chat },
          fetch: ((input, init) => {
            requests.push(fixtureRequestKey(input, init).path);
            return answer(input, init);
          }) as typeof fetch,
        },
      );
      expect(onSource).not.toHaveBeenCalled();
      expect(requests).toHaveLength(1);
      const { message, status } = error as SourceError;
      return { events: comparable(events), message, status };
    };

    const url = MISSING_PR_URL;
    const missing = await failing(url, ALL_FIXTURES);
    expect(missing.events.at(-1)).toMatchObject({ type: "error", code: "source_not_found" });
    // The same number, so the two differ in nothing but the answer of GitHub.
    const existing = withRepository(PRIVATE);
    for (const { entries } of existing) {
      for (const entry of entries) entry.path = entry.path.replace("/pulls/1", "/pulls/999999");
    }
    expect(await failing(url, existing)).toEqual(missing);

    const missingRepo = structuredClone(ALL_FIXTURES);
    for (const { entries } of missingRepo) {
      for (const entry of entries) {
        if (entry.path === `/repos/${OWNER}/${REPO}`) Object.assign(entry, { status: 404, body: { message: "Not Found" } });
      }
    }
    expect(await failing(REPO_URL, withRepository(PRIVATE))).toEqual(await failing(REPO_URL, missingRepo));
    expect(chat).not.toHaveBeenCalled();
  });

  it("reviews public targets and demos as before", async () => {
    for (const input of [{ url: PR_URL }, { url: REPO_URL }, { demo: DEMO_SLUG }]) {
      const strict = await run(input, { publicOnly: true });
      expect(comparable(strict.events)).toEqual(comparable((await run(input)).events));
    }
  });
});

describe("createSourceForTarget", () => {
  it("reads private code by default, which the CLI and the GitHub App need, and never with publicOnly", async () => {
    const target: ReviewTarget = { kind: "github_pr", owner: OWNER, repo: REPO, number: 1 };
    const options = {
      config: { github: { token: TOKEN } },
      fetch: createFixtureFetch(withRepository(PRIVATE)),
      maxFileBytes: 200_000,
    };
    const open = createSourceForTarget(target, options);
    expect((await open.info()).visibility).toBe("private");
    expect((await open.changedFiles())?.map((file) => file.path)).toEqual(PR_FILES);
    expect((await open.readFile("package.json")).content).toContain("codereview-ai");

    const strict = createSourceForTarget(target, { ...options, publicOnly: true });
    await expect(strict.info()).rejects.toMatchObject({ kind: "not_found" });
    await expect(strict.changedFiles()).rejects.toMatchObject({ kind: "not_found" });
  });

  it("builds a GitHub source for PR and repository targets", async () => {
    const fetchImpl = createFixtureFetch(ALL_FIXTURES);
    const pr = createSourceForTarget(
      { kind: "github_pr", owner: OWNER, repo: REPO, number: 1 },
      { config: NO_TOKEN, fetch: fetchImpl, maxFileBytes: 200_000 },
    );
    expect(pr.kind).toBe("github_pr");
    expect((await pr.info()).label).toBe(`${OWNER}/${REPO}#1`);

    const repo = createSourceForTarget(
      { kind: "github_repo", owner: OWNER, repo: REPO, ref: HEAD_SHA },
      { config: NO_TOKEN, fetch: fetchImpl, maxFileBytes: 200_000 },
    );
    expect(repo.kind).toBe("github_repo");
    expect((await repo.info()).ref).toBe(HEAD_SHA);
    expect(await repo.changedFiles()).toBeNull();
  });

  it("revalidates the target and throws InputError for an invalid one", () => {
    const bad = [
      { kind: "github_pr", owner: "-bad", repo: REPO, number: 1 },
      { kind: "github_pr", owner: OWNER, repo: "..", number: 1 },
      { kind: "github_pr", owner: OWNER, repo: REPO, number: 0 },
      { kind: "github_repo", owner: OWNER, repo: REPO, ref: "../main" },
      { kind: "local", root: "/" },
    ] as unknown as ReviewTarget[];
    for (const target of bad) {
      expect(() => createSourceForTarget(target, { config: NO_TOKEN, maxFileBytes: 1_000 })).toThrow(InputError);
    }
  });

  it("builds the demo source for demo targets, without GitHub or a token", async () => {
    const example = getDemoExample(DEMO_SLUG);
    const fetchSpy = vi.fn(createFixtureFetch(ALL_FIXTURES));
    const demo = createSourceForTarget(
      { kind: "demo", slug: DEMO_SLUG },
      { config: { github: { token: TOKEN } }, fetch: fetchSpy, maxFileBytes: 10 },
    );
    expect(demo.kind).toBe("demo");
    expect(await demo.info()).toMatchObject({ kind: "demo", title: example?.pr.title, ref: DEMO_HEAD_REF });
    expect(await demo.changedFiles()).toEqual(example?.changedFiles);
    const paths = (await demo.listFiles()).map((file) => file.path);
    expect(paths).toEqual(Object.keys(example?.files ?? {}).sort());
    expect(paths).not.toContain("answer-key.json");
    expect(paths).not.toContain("example.json");
    // maxFileBytes is passed through to the demo source.
    await expect(demo.readFile(paths[0])).rejects.toMatchObject({ kind: "too_large" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects an invalid demo slug (schema) and an unknown one (catalog) with InputError", () => {
    const invalid = () =>
      createSourceForTarget({ kind: "demo", slug: "../x" }, { config: NO_TOKEN, maxFileBytes: 1_000 });
    expect(invalid).toThrow(InputError);
    expect(invalid).toThrow("Invalid review target.");
    const unknown = () =>
      createSourceForTarget({ kind: "demo", slug: "no-such-example" }, { config: NO_TOKEN, maxFileBytes: 1_000 });
    expect(unknown).toThrow(InputError);
    expect(unknown).toThrow(UNKNOWN_DEMO_MESSAGE);
  });
});

/** A demo example on which the Mock reads several files (budget tests). */
const MULTI_FILE_SLUG = "java-n-plus-one";

/** A demo source whose four methods are spies that delegate to the real ones (call counts per method). */
function spiedDemoSource(slug = DEMO_SLUG) {
  const inner = createDemoSource(slug);
  const spies = {
    info: vi.fn(inner.info.bind(inner)),
    changedFiles: vi.fn(inner.changedFiles.bind(inner)),
    listFiles: vi.fn(inner.listFiles.bind(inner)),
    readFile: vi.fn(inner.readFile.bind(inner)),
  };
  const source: CodeSource = { kind: inner.kind, ...spies };
  return { source, spies };
}

async function runSource(
  source: CodeSource,
  options: Partial<ReviewSourceOptions> = {},
): Promise<{ outcome: ReviewSourceOutcome; events: RunEvent[] }> {
  const events: RunEvent[] = [];
  const outcome = await reviewSource(source, {
    provider: createMockProvider(),
    label: `demo/${DEMO_SLUG}`,
    emit: (event) => events.push(event),
    ...options,
  });
  return { outcome, events };
}

describe("reviewSource (P5): the engine entry for a source the caller built", () => {
  it.each(REVIEW_MODES)("runs %s on createDemoSource exactly like reviewTarget({ demo })", async (mode) => {
    const viaTarget = await run({ demo: DEMO_SLUG }, { mode });
    const viaSource = await runSource(createDemoSource(DEMO_SLUG), { mode });

    for (const event of viaSource.events) expect(RunEventSchema.safeParse(event).success).toBe(true);
    expect(viaSource.events.filter((event) => event.type === "done" || event.type === "error")).toHaveLength(1);
    expect(viaSource.events.map((event) => event.type)).toEqual(viaTarget.events.map((event) => event.type));
    expect(comparable(viaSource.events)).toEqual(comparable(viaTarget.events));
    expect(viaSource.outcome.result.findings).toEqual(viaTarget.outcome.result.findings);
    expect(viaSource.outcome.result.summary).toBe(viaTarget.outcome.result.summary);
    expect(viaSource.outcome.result.overallScore).toBe(viaTarget.outcome.result.overallScore);
    expect(viaSource.outcome.runId).not.toBe(viaTarget.outcome.runId);
    expect(viaSource.outcome.label).toBe(`demo/${DEMO_SLUG}`);
    expect(viaSource.outcome).not.toHaveProperty("target");
    expect(viaSource.outcome.mode).toBe(mode === "multi-agent" ? "multi-agent" : undefined);
    expect(viaSource.events[0]).toMatchObject({ type: "step_started", label: `Fetching demo/${DEMO_SLUG}` });
  });

  it("passes the sandbox only in multi-agent mode, and the Mock prover never creates one", async () => {
    const sandbox = recordingSandbox("vercel");
    const single = await runSource(createDemoSource(DEMO_SLUG), { sandbox });
    expect(single.events.at(-1)).not.toHaveProperty("sandbox");
    expect(single.outcome).not.toHaveProperty("mode");

    const multi = await runSource(createDemoSource(DEMO_SLUG), { mode: "multi-agent", sandbox });
    expect(multi.events.at(-1)).toMatchObject({ type: "done", mode: "multi-agent", sandbox: "vercel" });
    expect(multi.outcome).toMatchObject({ mode: "multi-agent", sandbox: "vercel" });
    expect(sandbox.creates).toEqual([]);
  });

  it("rejects an invalid mode with one error event and never touches the source", async () => {
    const { source, spies } = spiedDemoSource();
    const events: RunEvent[] = [];
    const error = await reviewSource(source, {
      provider: createMockProvider(),
      label: "dir",
      mode: "multi" as never,
      runId: "run-bad-mode",
      emit: (event) => events.push(event),
    }).then(
      () => {
        throw new Error("expected reviewSource to reject");
      },
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(InputError);
    expect((error as InputError).message).toBe(INVALID_REVIEW_MODE_MESSAGE);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "error",
      code: "input_error",
      message: INVALID_REVIEW_MODE_MESSAGE,
      retryable: false,
      runId: "run-bad-mode",
      seq: 0,
    });
    expect(RunEventSchema.safeParse(events[0]).success).toBe(true);
    for (const spy of Object.values(spies)) expect(spy).not.toHaveBeenCalled();

    // No sink, or a throwing sink: still the InputError, still no source call.
    await expect(
      reviewSource(source, { provider: createMockProvider(), label: "dir", mode: "nope" as never }),
    ).rejects.toBeInstanceOf(InputError);
    await expect(
      reviewSource(source, {
        provider: createMockProvider(),
        label: "dir",
        mode: 1 as never,
        emit: () => {
          throw new Error("sink closed");
        },
      }),
    ).rejects.toBeInstanceOf(InputError);
    for (const spy of Object.values(spies)) expect(spy).not.toHaveBeenCalled();
  });

  it("honours the caller's run id and limits (steps, file reads) in both modes", async () => {
    const steps = await runSource(createDemoSource(DEMO_SLUG), { runId: "run-src", limits: { maxSteps: 1 } });
    expect(steps.outcome).toMatchObject({ runId: "run-src", stopReason: "step_limit" });
    expect(steps.events.every((event) => event.runId === "run-src")).toBe(true);
    expect(steps.events.at(-1)).toMatchObject({ type: "done", stopReason: "step_limit" });

    // Default budget first, to know the Mock reads more than one file of this example.
    const free = spiedDemoSource(MULTI_FILE_SLUG);
    await runSource(free.source);
    expect(free.spies.readFile.mock.calls.length).toBeGreaterThan(1);

    for (const mode of REVIEW_MODES) {
      const limited = spiedDemoSource(MULTI_FILE_SLUG);
      const result = await runSource(limited.source, { mode, limits: { maxFileReads: 1 } });
      expect(limited.spies.readFile).toHaveBeenCalledTimes(1);
      expect(result.events.at(-1)?.type).toBe("done");
    }
  });

  it("keeps the stricter file-read budget of a source that is already a cachedSource", async () => {
    const { source, spies } = spiedDemoSource(MULTI_FILE_SLUG);
    const result = await runSource(cachedSource(source, { maxFileReads: 1 }), { limits: { maxFileReads: 50 } });
    expect(spies.readFile).toHaveBeenCalledTimes(1);
    expect(result.events.at(-1)?.type).toBe("done");
  });

  it("falls back to the source's own label when the caller's label is blank", async () => {
    const source = createDemoSource(DEMO_SLUG);
    const info = await source.info();
    const { outcome, events } = await runSource(source, { label: "   " });
    expect(events[0]).toMatchObject({ type: "step_started", stepId: "source", label: `Fetching ${info.label}` });
    expect(outcome.label).toBe(info.label);
  });
});
