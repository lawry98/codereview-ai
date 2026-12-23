/**
 * Integration of the agent runner (P1-T08) with the default, unscripted Mock provider policy (P1-T09) over real
 * `CodeSource`s: an in-memory pull request and the recorded GitHub fixture for PR #1. No network, no keys.
 */
import { describe, expect, it } from "vitest";

import { RunEventSchema, type RunEvent, type RunEventOf } from "../events";
import prJson from "../github/__fixtures__/pr-1.json";
import { createGitHubClient } from "../github/client";
import { createFixtureFetch, type GitHubFixture } from "../github/fixtures";
import { createGitHubSource } from "../github/source";
import { createMockProvider, MOCK_MODEL } from "../llm/mock";
import { MOCK_SUMMARY_PREFIX } from "../llm/mock-agent";
import { FindingWithIdSchema } from "../review/schema";
import { createMemorySource } from "../source/memory";
import type { CodeSource } from "../source/types";
import { runAgentReview } from "./run-agent";
import type { AgentOutcome } from "./types";

const PR_FIXTURE = prJson as GitHubFixture;
const PR_FIXTURE_LABEL = "lawry98/codereview-ai#1";

/** A PR that adds a lookup with an obvious SQL injection on line 4 of `src/db/users.ts`. */
const USERS_TS = [
  'import { db } from "./client";',
  "",
  "export async function findUser(name: string) {",
  '  return db.query("SELECT id, email FROM users WHERE name = \'" + name + "\'");',
  "}",
  "",
].join("\n");
const PLANTED_LINE = 4;
const USERS_PATCH = [
  "@@ -0,0 +1,5 @@",
  ...USERS_TS.split("\n")
    .slice(0, 5)
    .map((line) => `+${line}`),
].join("\n");
const CLIENT_TS = "export const db = { query: async (sql: string) => sql };\n";

function memoryPrSource(): CodeSource {
  return createMemorySource({
    info: { label: "acme/shop#7", kind: "github_pr", title: "Add user lookup" },
    files: { "src/db/users.ts": USERS_TS, "src/db/client.ts": CLIENT_TS },
    changedFiles: [
      { path: "src/db/users.ts", previousPath: null, status: "added", additions: 5, deletions: 0, patch: USERS_PATCH },
    ],
  });
}

function fixturePrSource(): CodeSource {
  const client = createGitHubClient({ fetch: createFixtureFetch(PR_FIXTURE) });
  return createGitHubSource(
    { kind: "github_pr", owner: "lawry98", repo: "codereview-ai", number: 1 },
    { client, maxFileBytes: 200_000 },
  );
}

interface Run {
  outcome: AgentOutcome;
  events: RunEvent[];
}

async function run(makeSource: () => CodeSource): Promise<Run> {
  const events: RunEvent[] = [];
  const outcome = await runAgentReview({
    provider: createMockProvider(),
    source: makeSource(),
    emit: (event) => events.push(event),
  });
  return { outcome, events };
}

/** The stream without fields that differ between identical runs: timestamps, run id and wall-clock duration. */
function comparable(events: readonly RunEvent[]): unknown[] {
  return events.map((event) => {
    const normalised = { ...event, ts: "", runId: "" };
    return normalised.type === "done" ? { ...normalised, durationMs: 0 } : normalised;
  });
}

function ofType<T extends RunEvent["type"]>(events: readonly RunEvent[], type: T): RunEventOf<T>[] {
  return events.filter((event): event is RunEventOf<T> => event.type === type);
}

async function expectWellFormedSimulatedRun(makeSource: () => CodeSource, label: string): Promise<Run> {
  const result = await run(makeSource);
  const { outcome, events } = result;
  const source = makeSource();
  const known = new Set((await source.listFiles()).map((file) => file.path));
  const changed = new Set(((await source.changedFiles()) ?? []).map((file) => file.path));

  // Every event validates; seq is 0..n-1; exactly one terminal event, last, and it is `done` (finished).
  for (const event of events) expect(RunEventSchema.safeParse(event).success).toBe(true);
  expect(events.map((event) => event.seq)).toEqual(events.map((_, index) => index));
  expect(events.filter((event) => event.type === "done" || event.type === "error")).toHaveLength(1);
  const done = events.at(-1);
  expect(done?.type).toBe("done");
  if (done?.type !== "done") throw new Error("expected a done event");
  expect(done.stopReason).toBe("finished");
  expect(outcome.stopReason).toBe("finished");
  expect(done.steps).toBe(outcome.steps);
  expect(outcome.label).toBe(label);
  expect(events[0]).toMatchObject({ type: "step_started", stepId: "source", label: `Fetching ${label}` });

  // Labelled simulated end to end.
  expect(done).toMatchObject({ simulated: true, provider: "mock", model: MOCK_MODEL });
  expect(outcome).toMatchObject({ simulated: true, provider: "mock", model: MOCK_MODEL });
  expect(done.summary.startsWith(MOCK_SUMMARY_PREFIX)).toBe(true);
  expect(outcome.result.summary).toBe(done.summary);
  expect(outcome.result.overallScore).toBe(done.overallScore);

  // Tool calls pair with results; the agent used the diff, then read only changed files, then called finish.
  const calls = ofType(events, "tool_call");
  const results = ofType(events, "tool_result");
  expect(results.map((r) => r.callId)).toEqual(calls.map((c) => c.callId));
  expect(calls[0]?.name).toBe("get_pr_diff");
  expect(calls.at(-1)?.name).toBe("finish");
  for (const call of calls.filter((c) => c.name === "read_file")) {
    expect(changed.has((call.input as { path: string }).path)).toBe(true);
  }

  // Findings: schema-valid, unique ids, on a known file, line within the file; events match the outcome.
  const findingEvents = ofType(events, "finding").map((event) => event.finding);
  expect(findingEvents).toEqual(outcome.result.findings);
  expect(done.findingCount).toBe(outcome.result.findings.length);
  expect(new Set(outcome.result.findings.map((f) => f.id)).size).toBe(outcome.result.findings.length);
  for (const finding of outcome.result.findings) {
    expect(FindingWithIdSchema.safeParse(finding).success).toBe(true);
    expect(known.has(finding.file ?? "")).toBe(true);
    const lines = (await source.readFile(finding.file ?? "")).content.split("\n").length;
    expect(finding.line).toBeGreaterThanOrEqual(1);
    expect(finding.line ?? 0).toBeLessThanOrEqual(lines);
  }
  return result;
}

describe("runAgentReview + default Mock provider (integration)", () => {
  it("reviews an in-memory PR: reads the diff, reports the planted SQL injection, finishes, labelled simulated", async () => {
    const { outcome } = await expectWellFormedSimulatedRun(memoryPrSource, "acme/shop#7");
    expect(outcome.result.findings).toContainEqual(
      expect.objectContaining({
        file: "src/db/users.ts",
        line: PLANTED_LINE,
        severity: "critical",
        category: "security",
      }),
    );
    expect(outcome.result.overallScore).toBeLessThan(10);
  });

  it("reviews the recorded GitHub PR #1 fixture end to end without network access", async () => {
    const { events } = await expectWellFormedSimulatedRun(fixturePrSource, PR_FIXTURE_LABEL);
    // README.md has no known language, so only the two changed TypeScript files are read.
    const reads = ofType(events, "tool_call")
      .filter((call) => call.name === "read_file")
      .map((call) => (call.input as { path: string }).path);
    expect(reads).toEqual(["src/app/api/analyze/route.ts", "src/lib/anthropic.ts"]);
  });

  it.each([
    ["in-memory PR", memoryPrSource],
    ["GitHub PR #1 fixture", fixturePrSource],
  ])("gives identical event streams on repeated runs (%s)", async (_name, makeSource) => {
    const first = await run(makeSource);
    const second = await run(makeSource);
    expect(first.outcome.runId).not.toBe(second.outcome.runId);
    expect(comparable(second.events)).toEqual(comparable(first.events));
    expect({ ...second.outcome, runId: "", durationMs: 0 }).toEqual({ ...first.outcome, runId: "", durationMs: 0 });
  });
});
