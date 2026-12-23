import { describe, expect, it } from "vitest";

import { getConfig, MIN_DEMO_SIGNING_SECRET_LENGTH } from "../config";
import { InputError, ProviderError } from "../errors";
import type { RunEvent } from "../events";
import { createMockProvider, MOCK_MODEL } from "../llm/mock";
import { MOCK_SUMMARY_PREFIX } from "../llm/mock-agent";
import type { ChatResponse, LLMProvider } from "../llm/types";
import { reviewTarget } from "../agent/review-target";
import { isSameRecordedRun, recordRun } from "./record";
import { createRunRecorder, MAX_RECORDING_BYTES, parseRecording, recordingByteLength } from "./recording";
import { REDACTED } from "./sanitize";

const SLUG = "ts-sql-injection";
const ID = `demo-${SLUG}`;
/** Not key-shaped, so only the exact-value layer (`secretValues(config)`) can redact it. */
const SIGNING_SECRET = "fake-signing-secret-for-record-tests".padEnd(MIN_DEMO_SIGNING_SECRET_LENGTH, "x");
const GITHUB_TOKEN = "fake-github-token-for-record-tests";

const config = getConfig({ DEMO_SIGNING_SECRET: SIGNING_SECRET, GITHUB_TOKEN });

/** The default Mock, but every summary it reports (and so the done event's) also contains `secret`. */
function leakingProvider(secret: string): LLMProvider {
  const mock = createMockProvider();
  const leak = (response: ChatResponse): ChatResponse => ({
    ...response,
    toolCalls: response.toolCalls.map((call) => ({
      ...call,
      input: JSON.parse(
        JSON.stringify(call.input).split(MOCK_SUMMARY_PREFIX).join(`${MOCK_SUMMARY_PREFIX} ${secret}`),
      ) as unknown,
    })),
  });
  return {
    id: mock.id,
    model: mock.model,
    simulated: mock.simulated,
    chat: async (req, opts) => leak(await mock.chat(req, opts)),
    stream: (req, opts) => mock.stream(req, opts),
  };
}

function lastEvent(events: readonly RunEvent[]): RunEvent | undefined {
  return events[events.length - 1];
}

describe("recordRun", () => {
  it("records a demo run with the Mock as a valid, simulated, sanitized recording", async () => {
    const recording = await recordRun({ demo: SLUG }, { provider: createMockProvider(), id: ID, config });

    expect(parseRecording(recording)).toEqual(recording);
    expect(recording).toMatchObject({
      v: 1,
      id: ID,
      expiresAt: null,
      target: { kind: "demo", slug: SLUG },
      label: `demo/${SLUG}`,
      provider: "mock",
      model: MOCK_MODEL,
      simulated: true,
    });
    expect(recording.createdAt).toBe(recording.events[0].ts);
    expect(recording.events.every((event) => event.runId === ID)).toBe(true);

    const done = lastEvent(recording.events);
    expect(done?.type).toBe("done");
    if (done?.type !== "done") return;
    expect(done.simulated).toBe(true);
    expect(done.summary.startsWith(MOCK_SUMMARY_PREFIX)).toBe(true);
    expect(recording.events.some((event) => event.type === "finding")).toBe(true);
    expect(recordingByteLength(recording)).toBeLessThan(MAX_RECORDING_BYTES);
  });

  it("redacts every secret value of the config, even one the run itself emitted", async () => {
    // Without sanitizing, the leaking provider's secret reaches the raw events.
    const raw = createRunRecorder();
    await reviewTarget(
      { demo: SLUG },
      { provider: leakingProvider(SIGNING_SECRET), emit: raw.sink, runId: ID, config },
    );
    expect(JSON.stringify(raw.events())).toContain(SIGNING_SECRET);

    const recording = await recordRun({ demo: SLUG }, { provider: leakingProvider(SIGNING_SECRET), id: ID, config });
    const json = JSON.stringify(recording);
    expect(json).not.toContain(SIGNING_SECRET);
    expect(json).not.toContain(GITHUB_TOKEN);
    expect(json).toContain(`${MOCK_SUMMARY_PREFIX} ${REDACTED}`);
    expect(recording.simulated).toBe(true);
  });

  it("is deterministic apart from wall-clock time", async () => {
    const first = await recordRun({ demo: SLUG }, { provider: createMockProvider(), id: ID, config });
    const second = await recordRun({ demo: SLUG }, { provider: createMockProvider(), id: ID, config });
    expect(isSameRecordedRun(first, second)).toBe(true);

    const shifted = {
      ...second,
      createdAt: "2030-01-01T00:00:00.000Z",
      events: second.events.map((event) =>
        event.type === "done"
          ? { ...event, ts: "2030-01-01T00:00:09.000Z", durationMs: event.durationMs + 1234 }
          : { ...event, ts: "2030-01-01T00:00:00.000Z" },
      ),
    };
    expect(isSameRecordedRun(first, shifted)).toBe(true);

    const other = await recordRun({ demo: "go-path-traversal" }, { provider: createMockProvider(), id: ID, config });
    expect(isSameRecordedRun(first, other)).toBe(false);
    expect(isSameRecordedRun(first, { ...first, label: "demo/other" })).toBe(false);
  });

  it("passes the agent limits through", async () => {
    const recording = await recordRun(
      { demo: SLUG },
      { provider: createMockProvider(), id: ID, config, limits: { maxSteps: 1 } },
    );
    const done = lastEvent(recording.events);
    expect(done?.type === "done" && done.steps).toBe(1);
    expect(done?.type === "done" && done.stopReason).toBe("step_limit");
  });

  it("records nothing when the run fails", async () => {
    const failing: LLMProvider = {
      ...createMockProvider(),
      id: "mock",
      model: MOCK_MODEL,
      simulated: true,
      chat: () => Promise.reject(new ProviderError("overloaded")),
      stream: () => {
        throw new ProviderError("overloaded");
      },
    };
    await expect(recordRun({ demo: SLUG }, { provider: failing, id: ID, config })).rejects.toBeInstanceOf(
      ProviderError,
    );
    await expect(
      recordRun({ demo: "nope" }, { provider: createMockProvider(), id: ID, config }),
    ).rejects.toBeInstanceOf(InputError);
  });

  it("rejects an invalid id before running anything", async () => {
    let calls = 0;
    const mock = createMockProvider();
    const counting: LLMProvider = {
      id: mock.id,
      model: mock.model,
      simulated: mock.simulated,
      chat: (req, opts) => {
        calls += 1;
        return mock.chat(req, opts);
      },
      stream: (req, opts) => mock.stream(req, opts),
    };
    for (const id of ["", "../x", "run:x", "x".repeat(65)]) {
      await expect(recordRun({ demo: SLUG }, { provider: counting, id, config })).rejects.toBeInstanceOf(InputError);
    }
    expect(calls).toBe(0);
  });
});
