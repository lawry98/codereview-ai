import { describe, expect, it } from "vitest";

import prJson from "./github/__fixtures__/pr-1.json";
import { createFixtureFetch, type GitHubFixture } from "./github/fixtures";
import * as core from "./index";

describe("core public API", () => {
  it("exposes the engine entry points", () => {
    for (const name of ["reviewCode", "createProvider", "getConfig", "createRunEmitter", "groupFindingsByCategory"]) {
      expect(typeof core[name as keyof typeof core], name).toBe("function");
    }
    expect(core.RunEventSchema.safeParse({}).success).toBe(false);
    expect(new core.InputError("bad")).toBeInstanceOf(core.CoreError);
  });

  it("exposes the store and rate limiter", async () => {
    for (const name of [
      "getStore",
      "createStore",
      "createMemoryStore",
      "createUpstashStore",
      "resetStoreForTests",
      "checkRateLimit",
      "recordUsage",
      "getClientIdentifier",
      "rateLimitKey",
    ]) {
      expect(typeof core[name as keyof typeof core], name).toBe("function");
    }
    expect(core.RATE_LIMIT_TTL_SECONDS).toBeGreaterThan(0);

    const store = core.createStore({ kind: "memory" });
    expect(store.kind).toBe("memory");
    expect(await core.checkRateLimit(store, "client", { limit: 1 })).toMatchObject({ allowed: true, remaining: 0 });
    await core.recordUsage(store, "client");
    expect(await core.checkRateLimit(store, "client", { limit: 1 })).toMatchObject({ allowed: false, remaining: 0 });
  });

  it("exposes the agent, source and GitHub entry points (P1)", () => {
    for (const name of [
      "reviewTarget",
      "runAgentReview",
      "runAgentLoop",
      "createFindingCollector",
      "scoreFromFindings",
      "resolveAgentLimits",
      "isAgentToolName",
      "availableAgentTools",
      "buildAgentSystemPrompt",
      "buildAgentUserPrompt",
      "parseGitHubUrl",
      "formatTargetLabel",
      "targetUrl",
      "createSourceForTarget",
      "createMemorySource",
      "cachedSource",
      "createGitHubSource",
      "createGitHubClient",
      "isTerminalEvent",
      "fenceUntrusted",
      "neutraliseTag",
      "escapeAttr",
    ]) {
      expect(typeof core[name as keyof typeof core], name).toBe("function");
    }

    expect(core.ReviewTargetInputSchema.safeParse({ url: "https://github.com/o/r/pull/1" }).success).toBe(true);
    expect(core.ReviewTargetInputSchema.safeParse({}).success).toBe(false);
    expect(core.ReviewTargetSchema.safeParse({ kind: "github_repo", owner: "o", repo: "r", ref: null }).success).toBe(
      true,
    );
    expect(new core.SourceError("not_found")).toBeInstanceOf(core.CoreError);
    expect(new core.SourceError("not_found").code).toBe("source_not_found");

    expect(core.DEFAULT_AGENT_LIMITS.maxSteps).toBeGreaterThan(0);
    expect(core.HARD_AGENT_LIMITS.maxSteps).toBeGreaterThan(core.DEFAULT_AGENT_LIMITS.maxSteps);
    expect(core.resolveAgentLimits({ maxSteps: 3 }).maxSteps).toBe(3);
    expect(core.AGENT_TOOL_NAMES).toContain("report_finding");
    expect(core.RUN_STOP_REASONS).toContain("finished");
    expect(core.SOURCE_KINDS).toContain("github_pr");
    expect(core.CHANGED_FILE_STATUSES).toContain("renamed");
    expect(core.SOURCE_STEP_ID).toBe("source");
    expect(core.isTerminalEvent({ type: "done" })).toBe(true);
    expect(core.isTerminalEvent({ type: "finding" })).toBe(false);

    const target = core.parseGitHubUrl("https://github.com/lawry98/codereview-ai/pull/1");
    expect(core.formatTargetLabel(target)).toBe("lawry98/codereview-ai#1");
    expect(core.targetUrl(target)).toBe("https://github.com/lawry98/codereview-ai/pull/1");
    expect(() => core.parseGitHubUrl("https://example.com/o/r")).toThrow(core.InputError);
    expect(core.MAX_GITHUB_URL_LENGTH).toBe(500);

    expect(core.fenceUntrusted(core.UNTRUSTED_CONTENT_TAG, "x", { path: "a.ts" })).toContain(
      `<${core.UNTRUSTED_CONTENT_TAG}`,
    );
    expect(core.UNTRUSTED_CODE_TAG).toBe("untrusted_code");
  });

  it("exposes the P2 shared contracts (demo target, demo/share config, secretValues)", () => {
    expect(core.SOURCE_KINDS).toContain("demo");
    expect(core.DEMO_SLUG_PATTERN.test("ts-sql-injection")).toBe(true);
    expect(core.DEMO_SLUG_PATTERN.test("../x")).toBe(false);
    expect(core.MAX_DEMO_SLUG_LENGTH).toBe(64);

    const demo: core.DemoTarget = { kind: "demo", slug: "ts-sql-injection" };
    expect(core.DemoTargetSchema.parse(demo)).toEqual(demo);
    expect(core.ReviewTargetSchema.parse(demo)).toEqual(demo);
    expect(core.GitHubTargetSchema.safeParse(demo).success).toBe(false);
    expect(core.formatTargetLabel(demo)).toBe("demo/ts-sql-injection");

    const github: core.GitHubTarget = core.parseGitHubUrl("octo/hello");
    expect(core.GitHubTargetSchema.parse(github)).toEqual({ kind: "github_repo", owner: "octo", repo: "hello", ref: null });

    expect(core.DEFAULT_DEMO_DAILY_LIMIT).toBe(30);
    expect(core.DEFAULT_SHARE_TTL_DAYS).toBe(30);
    expect(core.MAX_SHARE_TTL_DAYS).toBe(365);
    expect(core.MIN_DEMO_SIGNING_SECRET_LENGTH).toBe(32);
    const config = core.getConfig({});
    expect(config.demo).toEqual({ signingSecret: null, dailyLimit: 30 });
    expect(config.share.ttlSeconds).toBe(30 * 86_400);
    expect(core.secretValues(config)).toEqual([]);
    const secret = "s".repeat(core.MIN_DEMO_SIGNING_SECRET_LENGTH);
    expect(core.secretValues(core.getConfig({ DEMO_SIGNING_SECRET: secret }))).toEqual([secret]);
  });

  it("exposes the run recording contract and secret redaction (P2)", async () => {
    for (const name of [
      "createRunRecorder",
      "parseRecording",
      "recordingByteLength",
      "redactText",
      "redactSecrets",
      "createRedactingSink",
      "sanitizeRecording",
    ]) {
      expect(typeof core[name as keyof typeof core], name).toBe("function");
    }
    expect(core.RUN_RECORDING_VERSION).toBe(1);
    expect(core.MAX_RECORDING_EVENTS).toBe(2000);
    expect(core.MAX_RECORDING_BYTES).toBe(512 * 1024);
    expect(core.RECORDING_ID_PATTERN.test("demo-ts-sql-injection")).toBe(true);
    expect(core.REDACTED).toBe("[REDACTED]");
    expect(core.MIN_SECRET_LENGTH).toBe(8);
    expect(core.SECRET_PATTERNS.length).toBeGreaterThanOrEqual(8);
    expect(core.RunRecordingSchema.safeParse({}).success).toBe(false);

    const secret = "s".repeat(core.MIN_DEMO_SIGNING_SECRET_LENGTH);
    const config = core.getConfig({ DEMO_SIGNING_SECRET: secret });
    const provider = core.createProvider({ config });
    const recorder = core.createRunRecorder();
    await core.reviewCode(
      { code: `const signingSecret = "${secret}";\n`, language: "typescript" },
      { provider, emit: recorder.sink, runId: "rec_barrel" },
    );
    const recording: core.RunRecording = core.sanitizeRecording(
      recorder.toRecording({
        id: "rec_barrel",
        target: null,
        label: "TypeScript snippet",
        provider: provider.id,
        model: provider.model,
        simulated: provider.simulated,
      }),
      { secrets: core.secretValues(config) },
    );
    expect(core.parseRecording(recording)).toEqual(recording);
    expect(recording.simulated).toBe(true);
    expect(JSON.stringify(recording)).not.toContain(secret);
    expect(core.recordingByteLength(recording)).toBeLessThan(core.MAX_RECORDING_BYTES);
    expect(core.redactText(`key ${secret}`, core.secretValues(config))).toBe("key [REDACTED]");
  });

  it("reviews a GitHub PR with zero secrets through the barrel (recorded fixture)", async () => {
    const provider = core.createProvider({ config: core.getConfig({}) });
    const events: core.RunEvent[] = [];

    const outcome = await core.reviewTarget(
      { url: "https://github.com/lawry98/codereview-ai/pull/1" },
      {
        provider,
        config: core.getConfig({}),
        fetch: createFixtureFetch(prJson as GitHubFixture),
        emit: (event) => events.push(event),
      },
    );

    expect(outcome).toMatchObject({ provider: "mock", simulated: true, stopReason: "finished" });
    expect(outcome.target).toEqual({ kind: "github_pr", owner: "lawry98", repo: "codereview-ai", number: 1 });
    expect(events.filter(core.isTerminalEvent)).toEqual([events.at(-1)]);
    expect(events.at(-1)).toMatchObject({ type: "done", simulated: true, stopReason: "finished" });
  });

  it("exposes the demo catalog, demo source and target parser (P2) without the builder or fs reader", async () => {
    for (const name of [
      "createDemoSource",
      "listDemoExamples",
      "getDemoExample",
      "getBundledRecording",
      "isDemoSlug",
      "parseReviewTargetInput",
      "demoRecordingId",
    ]) {
      expect(typeof core[name as keyof typeof core], name).toBe("function");
    }
    for (const name of ["buildDemoExample", "buildDemoCatalog", "readDemoExamples", "writeDemoArtifacts"]) {
      expect(name in core, name).toBe(false);
    }

    const summaries: core.DemoExampleSummary[] = core.listDemoExamples();
    expect(summaries.length).toBeGreaterThan(0);
    const slug = summaries[0].slug;
    expect(core.isDemoSlug(slug)).toBe(true);
    const example: core.DemoExample | null = core.getDemoExample(slug);
    expect(example?.slug).toBe(slug);
    expect(core.getBundledRecording("demo-nope")).toBeNull();
    expect(core.demoRecordingId(slug)).toBe(`demo-${slug}`);

    expect(core.parseReviewTargetInput({ demo: slug })).toEqual({ kind: "demo", slug });
    expect(core.parseReviewTargetInput({ url: "https://github.com/o/r/pull/1" })).toEqual({
      kind: "github_pr",
      owner: "o",
      repo: "r",
      number: 1,
    });
    expect(() => core.parseReviewTargetInput({ demo: "nope" })).toThrow(core.InputError);

    const source = core.createDemoSource(slug);
    expect(source.kind).toBe("demo");
    expect(await source.info()).toMatchObject({
      kind: "demo",
      ref: core.DEMO_HEAD_REF,
      baseRef: core.DEMO_BASE_REF,
    });
  });

  it("reviews a demo example with zero secrets through the barrel", async () => {
    const provider = core.createProvider({ config: core.getConfig({}) });
    const events: core.RunEvent[] = [];

    const outcome = await core.reviewTarget(
      { demo: "ts-sql-injection" },
      { provider, config: core.getConfig({}), emit: (event) => events.push(event) },
    );

    expect(outcome).toMatchObject({ provider: "mock", simulated: true, label: "demo/ts-sql-injection" });
    expect(outcome.target).toEqual({ kind: "demo", slug: "ts-sql-injection" });
    expect(events.filter(core.isTerminalEvent)).toEqual([events.at(-1)]);
    expect(events.at(-1)).toMatchObject({ type: "done", simulated: true });
  });

  it("reviews a snippet with zero secrets through the barrel", async () => {
    const provider = core.createProvider({ config: core.getConfig({}) });
    const events: core.RunEvent[] = [];

    const outcome = await core.reviewCode(
      { code: "def f(items):\n    for i in range(len(items)):\n        print(items[i])\n", language: "python" },
      { provider, emit: (event) => events.push(event) },
    );

    expect(outcome).toMatchObject({ provider: "mock", simulated: true });
    expect(events[0].type).toBe("step_started");
    expect(events.at(-1)?.type).toBe("done");
  });
});
