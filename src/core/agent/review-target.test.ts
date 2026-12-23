/**
 * `reviewTarget` end to end over the recorded GitHub fixtures (P1-T04) with the default, unscripted Mock provider:
 * URL -> target -> GitHub source -> agent run. No network, no keys.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { InputError, SourceError } from "../errors";
import { RunEventSchema, type RunEvent, type RunEventOf } from "../events";
import notFoundJson from "../github/__fixtures__/not-found.json";
import prJson from "../github/__fixtures__/pr-1.json";
import repoJson from "../github/__fixtures__/repo.json";
import { createFixtureFetch, type GitHubFixture } from "../github/fixtures";
import { GITHUB_URL_ERROR_MESSAGE, MAX_GITHUB_URL_LENGTH } from "../github/url";
import { createMockProvider, MOCK_MODEL } from "../llm/mock";
import { MOCK_SUMMARY_PREFIX } from "../llm/mock-agent";
import { createSourceForTarget } from "../source/resolve";
import type { ReviewTarget } from "../source/types";
import {
  reviewTarget,
  ReviewTargetInputSchema,
  type ReviewTargetOptions,
  type ReviewTargetOutcome,
} from "./review-target";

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

describe("createSourceForTarget", () => {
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

  it("rejects demo targets until the demo catalog exists (placeholder)", () => {
    expect(() =>
      createSourceForTarget({ kind: "demo", slug: "ts-sql-injection" }, { config: NO_TOKEN, maxFileBytes: 1_000 }),
    ).toThrow(new InputError("Demo examples are not available yet."));
  });
});
