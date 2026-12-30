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

  it("exposes the store and the client identifier, not the retired daily limiter", async () => {
    for (const name of [
      "getStore",
      "createStore",
      "createMemoryStore",
      "createUpstashStore",
      "resetStoreForTests",
      "getClientIdentifier",
    ]) {
      expect(typeof core[name as keyof typeof core], name).toBe("function");
    }
    // Demo credits (`consumeCredit`) replaced the check-then-record limiter in P2-T11.
    for (const name of ["checkRateLimit", "recordUsage", "rateLimitKey", "RATE_LIMIT_TTL_SECONDS"]) {
      expect(name in core, name).toBe(false);
    }

    const store = core.createStore({ kind: "memory" });
    expect(store.kind).toBe("memory");
    expect(await store.incr("counter")).toBe(1);
    expect(core.getClientIdentifier(new Headers({ "x-real-ip": "192.0.2.1" }))).toBe("192.0.2.1");
  });

  it("exposes what accounts are built on", async () => {
    for (const name of [
      "accountsStatus",
      "accountsEnabled",
      "accountsOrigin",
      "accountsCredentials",
      "accountRunsKey",
      "sessionKey",
      "rateCounterKey",
      "parseTriageField",
      "parseRecord",
      "parseRecords",
      "commitWrite",
    ]) {
      expect(typeof core[name as keyof typeof core], name).toBe("function");
    }
    expect(core.accountsEnabled(core.getConfig({}))).toBe(false);
    expect(core.MAX_HISTORY_ENTRIES).toBe(300);
    expect(core.parseRecord(core.AccountSettingsSchema, core.DEFAULT_ACCOUNT_SETTINGS)).toEqual({
      v: 1,
      reviewMode: "single-agent",
    });
    const store: core.AccountStore = core.createStore({ kind: "memory" });
    expect(await store.setIfAbsent("k", 1, { ttlSeconds: 1 })).toBe(true);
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
    expect(core.MIN_CUT_SECRET_LENGTH).toBe(12);
    expect(core.MIN_CUT_PREFIX_LENGTH).toBe(8);
    expect(core.TRUNCATION_MARKER).toBe(core.truncateText("abc", 2).slice(-1));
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

  it("exposes finding titles, the reviewed source, patch redaction and the cost of a run", () => {
    for (const name of [
      "normaliseTitle",
      "findingHeadline",
      "shortLine",
      "toFinding",
      "buildReviewedSource",
      "observeReviewedSource",
      "omitPatch",
      "redactPatch",
      "redactReviewedSource",
      "fitRecording",
      "runCostUsd",
    ]) {
      expect(typeof core[name as keyof typeof core], name).toBe("function");
    }
    expect(core.MAX_FINDING_TITLE_CHARS).toBe(80);
    expect(core.MAX_REVIEWED_SOURCE_BYTES).toBe(256 * 1024);
    expect(core.MAX_REVIEWED_PATCH_CHARS).toBe(24_000);
    expect(core.PATCH_OMISSIONS).toEqual(["unavailable", "budget", "redacted"]);
    expect(core.PATCH_TRUNCATED_MARKER).toBe("... (patch truncated)");
    expect(core.ModelFindingSchema.shape.title.parse(undefined)).toBeNull();
    expect(core.ReviewedSourceSchema.safeParse({}).success).toBe(false);
  });

  it("exposes demo credits, BYOK, share links and replay pacing (P2)", async () => {
    for (const name of [
      "consumeCredit",
      "getCreditStatus",
      "creditLimitsFromConfig",
      "creditKeys",
      "resolveSigningSecret",
      "createVisitorId",
      "signVisitorId",
      "verifyVisitorCookie",
      "hashClientIp",
      "utcDay",
      "nextUtcMidnight",
      "parseByok",
      "createShareId",
      "isShareId",
      "runKey",
      "saveRun",
      "loadRun",
      "getRun",
      "clampReplaySpeed",
      "resolveReplayPacing",
      "replayDelays",
      "replayEvents",
      "defaultReplaySleep",
    ]) {
      expect(typeof core[name as keyof typeof core], name).toBe("function");
    }
    expect(core.CREDITS_TTL_SECONDS).toBe(2 * 86_400);
    expect(core.BYOK_PROVIDERS).toEqual(["anthropic", "openai"]);
    expect(core.BYOK_KEY_MIN_LENGTH).toBe(20);
    expect(core.BYOK_KEY_MAX_LENGTH).toBe(512);
    expect(core.SHARE_ID_BYTES).toBe(16);
    expect(core.BUNDLED_RECORDING_PREFIX).toBe("demo-");
    expect(core.MEMORY_STORE_MAX_TTL_SECONDS).toBe(86_400);
    expect(core.DEFAULT_REPLAY_PACING.maxTotalMs).toBe(60_000);
    expect([core.MIN_REPLAY_SPEED, core.MAX_REPLAY_SPEED]).toEqual([0.5, 8]);

    // Credits: one visitor, one credit, through the barrel.
    const config = core.getConfig({ RATE_LIMIT_PER_DAY: "1" });
    const { secret } = core.resolveSigningSecret(config);
    const visitorId = core.createVisitorId();
    expect(core.VISITOR_ID_PATTERN.test(visitorId)).toBe(true);
    expect(await core.verifyVisitorCookie(await core.signVisitorId(visitorId, secret), secret)).toBe(visitorId);
    const subject: core.CreditSubject = {
      visitorId,
      ipHash: await core.hashClientIp("192.0.2.1", secret),
      limits: core.creditLimitsFromConfig(config),
    };
    const store = core.createMemoryStore();
    expect(await core.consumeCredit(store, subject)).toMatchObject({ allowed: true, remaining: 0 });
    expect(await core.consumeCredit(store, subject)).toMatchObject({ allowed: false, scope: "visitor" });
    expect(await core.getCreditStatus(store, subject)).toMatchObject({ limit: 1, remaining: 0 });

    // BYOK: valid -> parsed; invalid -> InputError with the fixed message.
    const apiKey = "sk-" + "ant-" + "b".repeat(30);
    const byok: core.Byok | null = core.parseByok({ provider: "openai", apiKey });
    expect(byok).toEqual({ provider: "openai", apiKey });
    expect(core.parseByok(undefined)).toBeNull();
    expect(() => core.parseByok({ provider: "openai", apiKey: "short" })).toThrow(core.BYOK_INVALID_MESSAGE);
    expect(core.ByokSchema.safeParse({ provider: "mock", apiKey }).success).toBe(false);

    // Share links: a sanitized run saved and loaded by its share id.
    const id = core.createShareId();
    expect(core.isShareId(id) && core.SHARE_ID_PATTERN.test(id)).toBe(true);
    expect(core.runKey(id)).toBe(`run:${id}`);
    const provider = core.createProvider({ config });
    const recorder = core.createRunRecorder();
    await core.reviewCode(
      { code: `const key = "${apiKey}";\n`, language: "typescript" },
      { provider, emit: recorder.sink, runId: "run_barrel_share" },
    );
    const recording = recorder.toRecording({
      id,
      target: null,
      label: "TypeScript snippet",
      provider: provider.id,
      model: provider.model,
      simulated: provider.simulated,
    });
    const saved: core.SaveRunResult = await core.saveRun(store, recording, { ttlSeconds: 3600, secrets: [apiKey] });
    expect(saved.saved).toBe(true);
    const loaded = await core.getRun(id, { store });
    expect(loaded?.id).toBe(id);
    expect(JSON.stringify(loaded)).not.toContain(apiKey);
    expect(await core.loadRun(store, "../x")).toBeNull();

    // Replay pacing: delays from event timestamps, events yielded in order.
    const events = (loaded as core.RunRecording).events;
    const delays = core.replayDelays(events);
    expect(delays).toHaveLength(events.length);
    expect(delays[0]).toBe(core.DEFAULT_REPLAY_PACING.initialDelayMs);
    expect(core.clampReplaySpeed(100)).toBe(8);
    const replayed: core.RunEvent[] = [];
    for await (const event of core.replayEvents(events, { sleep: async () => undefined })) replayed.push(event);
    expect(replayed).toEqual(events);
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

  it("exposes prices, the eval rules, schemas, runner and published index (P3) without the Node-only modules", async () => {
    for (const name of [
      "getModelPrice",
      "costUsd",
      "categoriesCompatible",
      "getPublishedEvals",
      "parseEvalResults",
      "evalConfigId",
      "evalResultsId",
      "scoreCase",
      "aggregateResults",
      "parseEvalBudgetUsd",
      "createBudgetedProvider",
      "isBudgetExceededError",
      "runEvalCase",
      "runEvalSuite",
      "evalRunId",
    ]) {
      expect(typeof core[name as keyof typeof core], name).toBe("function");
    }
    // Node-only: the case loader (evals/cases), the results files (evals/results-fs) and the CLI (evals/cli).
    for (const name of [
      "loadEvalCases",
      "summarizeSuite",
      "DEFAULT_EVAL_CASES_ROOT",
      "writeEvalResults",
      "readPublishedResults",
      "buildPublishedIndex",
      "writePublishedIndex",
      "serializePublishedIndex",
      "DEFAULT_EVAL_RESULTS_DIR",
      "DEFAULT_EVAL_LOCAL_DIR",
      "runEvalCommand",
      "EVAL_USAGE",
    ]) {
      expect(name in core, name).toBe(false);
    }

    // Prices: one table, exact ids only, cost from usage.
    expect(core.PRICE_TABLE.length).toBeGreaterThan(0);
    const price: core.ModelPrice | null = core.getModelPrice("anthropic", core.DEFAULT_ANTHROPIC_MODEL);
    expect(price).not.toBeNull();
    expect(core.ModelPriceSchema.parse(price)).toEqual(price);
    expect(core.getModelPrice("anthropic", "unpriced-x")).toBeNull();
    expect(core.getModelPrice("mock", core.MOCK_MODEL)?.model).toBe(core.ANY_MODEL);
    const usage = { inputTokens: 1_000_000, outputTokens: 0 };
    expect(core.costUsd(usage, price as core.ModelPrice)).toBe((price as core.ModelPrice).inputPerMTok);

    // Matching rules.
    expect(core.LINE_TOLERANCE).toBe(3);
    expect(core.MATCHING_RULE_VERSION).toBe(1);
    expect(core.categoriesCompatible("bug", "security")).toBe(true);
    expect(core.categoriesCompatible("security", "performance")).toBe(false);
    expect(core.COMPATIBLE_CATEGORY_PAIRS.length).toBeGreaterThan(0);

    // Budget.
    expect(core.EVAL_BUDGET_ENV_VAR).toBe("EVAL_BUDGET_USD");
    expect(core.parseEvalBudgetUsd(undefined)).toBe(core.DEFAULT_EVAL_BUDGET_USD);
    expect(() => core.parseEvalBudgetUsd("abc")).toThrow(core.ConfigError);
    expect(core.isBudgetExceededError(new core.BudgetExceededError(1, 1))).toBe(true);

    // Published index: the committed one, with the suite summary and no results yet.
    const index: core.PublishedEvalIndex = core.getPublishedEvals();
    expect(index.v).toBe(core.PUBLISHED_EVAL_INDEX_VERSION);
    expect(core.PublishedEvalIndexSchema.parse(index)).toEqual(index);
    const suite: core.SuiteSummary = index.suite;
    expect(suite.caseCount).toBe(40);

    // One demo example as a Mock subset run, scored and validated through the barrel.
    const slug = "js-jwt-decode";
    const example = core.getDemoExample(slug) as core.DemoExample;
    const zone: core.NeutralZone | undefined = example.answerKey.neutral?.[0];
    expect(zone?.categories).toEqual(["security"]);
    const results: core.EvalResults = await core.runEvalSuite({
      cases: [{ id: slug, origin: "demo", example }],
      suite,
      provider: core.createMockProvider(),
      price: core.getModelPrice("mock", core.MOCK_MODEL) as core.ModelPrice,
      budgetUsd: core.DEFAULT_EVAL_BUDGET_USD,
      subset: true,
    });
    expect(core.parseEvalResults(results)).toEqual(results);
    expect(results).toMatchObject({ v: core.EVAL_RESULTS_VERSION, simulated: true, subset: true, complete: false });
    expect(results.stoppedReason).toBeNull();
    expect(results.config.id).toBe(core.evalConfigId("single-agent", "mock", core.MOCK_MODEL));
    expect(results.id).toBe(core.evalResultsId(results.createdAt, results.config.id));
    const caseResult: core.EvalCaseResult = results.cases[0];
    expect(caseResult).toMatchObject({ id: slug, status: "done" });
    expect(core.PublishedEvalResultsSchema.safeParse(results).success).toBe(false);
    expect(core.EvalResultsSchema.safeParse(results).success).toBe(true);
  });

  it("exposes the multi-agent eval verification stats (P4): schemas, scoring and a Mock multi-agent run", async () => {
    expect(typeof core.scoreVerification).toBe("function");
    expect(core.EVAL_MODES).toBe(core.REVIEW_MODES);

    const slug = "js-jwt-decode";
    const example = core.getDemoExample(slug) as core.DemoExample;
    const bugs = example.answerKey.bugs.length;
    const counts: core.VerificationCounts = { reported: 0, merged: 0, dropped: 0, beforeVerifier: [] };
    const empty: core.EvalCaseVerification = core.scoreVerification(counts, example.answerKey);
    expect(empty).toEqual({ reported: 0, merged: 0, dropped: 0, before: { tp: 0, fp: 0, fn: bugs, neutral: 0 } });
    expect(core.EvalCaseVerificationSchema.parse(empty)).toEqual(empty);
    expect(core.EvalCaseVerificationSchema.safeParse({ ...empty, extra: 1 }).success).toBe(false);

    // One demo example as a simulated Mock multi-agent subset run (no sandbox): what merge and verifier changed.
    const run: core.EvalCaseRun = await core.runEvalCase(
      { id: slug, origin: "demo", example },
      { provider: core.createMockProvider(), mode: "multi-agent" },
    );
    if (run.status !== "done") throw new Error("expected a done case");
    const raw: core.EvalCaseVerificationRun | undefined = run.verification;
    expect(raw?.reported).toBe(run.findings.length + (raw?.merged ?? 0) + (raw?.dropped ?? 0));

    const results: core.EvalResults = await core.runEvalSuite({
      cases: [{ id: slug, origin: "demo", example }],
      suite: core.getPublishedEvals().suite,
      provider: core.createMockProvider(),
      price: core.getModelPrice("mock", core.MOCK_MODEL) as core.ModelPrice,
      budgetUsd: core.DEFAULT_EVAL_BUDGET_USD,
      mode: "multi-agent",
      subset: true,
    });
    expect(core.parseEvalResults(results)).toEqual(results);
    expect(results).toMatchObject({ simulated: true, subset: true, complete: false });
    expect(results.config.id).toBe(core.evalConfigId("multi-agent", "mock", core.MOCK_MODEL));
    expect(core.EvalCaseVerificationSchema.safeParse(results.cases[0].verification).success).toBe(true);
    const totals: core.EvalVerificationTotals | undefined = results.totals.verification;
    expect(core.EvalVerificationTotalsSchema.parse(totals)).toEqual(totals);
    expect(totals?.reported).toBe(results.cases[0].verification?.reported);
  });

  it("exposes the review modes, multi-agent review and sandbox proofs (P4) without the sandbox:check command", async () => {
    for (const name of [
      "parseReviewMode",
      "runMultiAgentReview",
      "splitRunLimits",
      "mergeFindings",
      "isSpecialistId",
      "specialistById",
      "sandboxProofStatus",
      "sandboxErrorMessage",
      "isSandboxError",
      "runSandboxProofs",
      "selectProofCandidates",
      "resolveSandbox",
      "resetSandboxDetection",
      "createDockerSandboxProvider",
      "createVercelSandboxProvider",
      "getSandboxConfig",
    ]) {
      expect(typeof core[name as keyof typeof core], name).toBe("function");
    }
    // Script-only (`npm run sandbox:check`, sandbox/check), adapter internals and orchestrator internals stay out.
    for (const name of [
      "runSandboxCheckCommand",
      "runSandboxSmoke",
      "SANDBOX_CHECK_USAGE",
      "SANDBOX_CHECK_EXIT_CODES",
      "SANDBOX_SMOKE_FIXTURES",
      "checkDockerAvailability",
      "checkVercelAvailability",
      "defaultDockerRunner",
      "loadVercelSandboxSdk",
      "knownFileCheck",
      "verifyFindings",
      "createTokenPool",
    ]) {
      expect(name in core, name).toBe(false);
    }

    // Modes: one vocabulary, single-agent by default.
    const modes: readonly core.ReviewMode[] = core.REVIEW_MODES;
    expect(modes).toEqual(["single-agent", "multi-agent"]);
    expect(core.DEFAULT_REVIEW_MODE).toBe("single-agent");
    expect(core.parseReviewMode(undefined)).toBe("single-agent");
    expect(() => core.parseReviewMode("nope")).toThrow(core.InputError);
    expect(core.INVALID_REVIEW_MODE_MESSAGE).toContain("multi-agent");
    expect(core.DONE_SANDBOX_VALUES).toEqual([...core.SANDBOX_KINDS, "off"]);

    // Roster, limit split and merge.
    const roster: readonly core.Specialist[] = core.SPECIALISTS;
    expect(roster.map((entry) => entry.id)).toEqual([...core.SPECIALIST_IDS]);
    expect(core.isSpecialistId("security")).toBe(true);
    expect(core.specialistById("nope")).toBeNull();
    const split: core.RunLimitSplit = core.splitRunLimits(core.DEFAULT_AGENT_LIMITS, roster.length, { sandbox: true });
    const wallMs = core.DEFAULT_AGENT_LIMITS.maxWallTimeMs;
    expect(split.verifyEndMs).toBe(core.MULTI_AGENT_SHARES.verifyEndWithSandbox * wallMs);
    expect(split.sandboxEndMs).toBe(wallMs);
    const merged: core.MergeResult = core.mergeFindings([]);
    expect(merged).toEqual({ kept: [], duplicates: [] });
    expect(core.MERGE_STEP_ID).toBe("merge");

    // Sandbox contracts and status.
    const limits: core.SandboxLimits = core.DEFAULT_SANDBOX_LIMITS;
    expect(limits.maxProofs).toBe(2);
    expect(core.SANDBOX_RUNTIMES).toEqual(["node", "python"]);
    expect(core.SANDBOX_PROOF_STATUSES).toContain("proven");
    const failed = { exitCode: 1, timedOut: false };
    expect(core.sandboxProofStatus(failed, { exitCode: 0, timedOut: false })).toBe("proven");
    expect(core.sandboxErrorMessage(new Error("raw"))).toBe(core.GENERIC_SANDBOX_ERROR_MESSAGE);
    expect(core.isSandboxError(new core.SandboxError("create_failed"))).toBe(true);
    expect(core.SANDBOX_ERROR_MESSAGES.create_failed.length).toBeGreaterThan(0);

    // Detection through the barrel: off is answered at once (no process, nothing memoised).
    core.resetSandboxDetection();
    const config = core.getConfig({ SANDBOX_PROVIDER: "off" });
    expect(config.sandbox).toEqual(core.getSandboxConfig({ SANDBOX_PROVIDER: "off" }));
    expect(core.SANDBOX_PROVIDER_SETTINGS).toContain("auto");
    const availability: core.SandboxAvailability = await core.resolveSandbox(config);
    expect(availability.available).toBe(false);

    // Adapters build without starting anything (Docker: injected runner; Vercel: the SDK loads only on create).
    const docker: core.SandboxProvider = core.createDockerSandboxProvider({
      run: () => Promise.reject(new Error("no docker in tests")),
    });
    expect(docker.kind).toBe("docker");
    expect(core.createVercelSandboxProvider({ onVercel: false, credentials: null }).kind).toBe("vercel");

    // No candidate: no proof, no call, no sandbox.
    const emitter = core.createRunEmitter("run-p4", () => {});
    const none: core.SandboxProofsResult = await core.runSandboxProofs({
      provider: core.createMockProvider(),
      sandbox: docker,
      source: core.createDemoSource("ts-sql-injection"),
      findings: [],
      emitter,
      deadlineAt: Number.MAX_SAFE_INTEGER,
      tokenPool: { remaining: () => 1_000, charge: () => {} },
      maxOutputTokens: 1_000,
    });
    expect(none).toEqual({ proofs: [], usage: { inputTokens: 0, outputTokens: 0 }, calls: 0, unansweredCalls: 0 });

    // A multi-agent demo review through the barrel with a fake sandbox: the Mock prover declines, nothing is created.
    let creates = 0;
    const sandbox: core.SandboxProvider = {
      kind: "docker",
      create: () => {
        creates += 1;
        return Promise.reject(new Error("not expected"));
      },
    };
    const events: core.RunEvent[] = [];
    const outcome = await core.reviewTarget(
      { demo: "ts-sql-injection" },
      { provider: core.createMockProvider(), mode: "multi-agent", sandbox, emit: (event) => events.push(event) },
    );
    expect(events.at(-1)).toMatchObject({ type: "done", mode: "multi-agent", sandbox: "docker", simulated: true });
    if (outcome.mode !== "multi-agent") throw new Error("expected a multi-agent outcome");
    const multi: core.MultiAgentOutcome = outcome;
    expect(multi.proofs.length).toBeGreaterThan(0);
    expect(multi.proofs.every((proof) => proof.status === "not_testable")).toBe(true);
    expect(creates).toBe(0);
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

  it("records a demo run and serves the bundled recordings through the barrel (P2)", async () => {
    expect(typeof core.recordRun).toBe("function");
    const config = core.getConfig({});
    const provider = core.createProvider({ config });
    const options: core.RecordRunOptions = { provider, id: "demo-ts-sql-injection", config };
    const recording = await core.recordRun({ demo: "ts-sql-injection" }, options);
    expect(core.parseRecording(recording)).toEqual(recording);
    expect(recording).toMatchObject({ id: "demo-ts-sql-injection", provider: "mock", simulated: true });
    expect(recording.expiresAt).toBeNull();

    const bundled = await core.getRun("demo-ts-sql-injection", { store: core.createMemoryStore() });
    expect(bundled).toMatchObject({ id: "demo-ts-sql-injection", target: { kind: "demo", slug: "ts-sql-injection" } });
    expect(bundled?.simulated).toBe(bundled?.provider === "mock");
  });

  it("exposes reviewSource and the run report (P5) without a filesystem source", async () => {
    for (const name of ["reviewSource", "buildRunReport", "failsThreshold", "formatRunReportText", "isFailOn"]) {
      expect(typeof core[name as keyof typeof core], name).toBe("function");
    }
    // The local directory source (Node fs) is CLI-only (P5-plan-01): no web, MCP or webhook code can reach it.
    for (const name of ["createLocalSource", "LOCAL_SOURCE_REF", "LOCAL_IGNORED_DIRS", "LOCAL_MAX_FILES"]) {
      expect(name in core, name).toBe(false);
    }
    expect(core.RUN_REPORT_VERSION).toBe(1);
    expect(core.FAIL_ON_LEVELS).toEqual(["none", "info", "warning", "critical"]);
    expect(core.SEVERITY_RANK).toEqual({ critical: 3, warning: 2, info: 1 });
    expect(core.SIMULATED_REPORT_LINE).toContain("SIMULATED");
    expect(core.RUN_NOT_FINISHED_MESSAGE).toBe("The run did not finish.");
    expect(core.INVALID_RUN_EVENTS_MESSAGE.length).toBeGreaterThan(0);
    expect(core.RunReportErrorSchema.safeParse({ code: "x", message: "", retryable: false }).success).toBe(true);
    expect(core.isFailOn("warning")).toBe(true);

    // A demo source built by the caller, reviewed through the barrel and reported with the one report shape.
    const events: core.RunEvent[] = [];
    const options: core.ReviewSourceOptions = {
      provider: core.createMockProvider(),
      label: "demo/ts-sql-injection",
      emit: (event) => events.push(event),
    };
    const source = core.createDemoSource("ts-sql-injection");
    const outcome: core.ReviewSourceOutcome = await core.reviewSource(source, options);
    expect(outcome).toMatchObject({ provider: "mock", simulated: true, label: "demo/ts-sql-injection" });

    const runBy: core.RunReportRunBy = { provider: "mock", model: outcome.model, simulated: true };
    const reportOptions: core.BuildRunReportOptions = { label: outcome.label, runBy };
    const report: core.RunReport = core.buildRunReport(events, reportOptions);
    expect(core.RunReportSchema.parse(report)).toEqual(report);
    const status: core.RunReportStatus = report.status;
    expect(status).toBe("done");
    expect(report.findings).toEqual(outcome.result.findings);
    const failOn: core.FailOn = "critical";
    expect(core.failsThreshold(report, failOn)).toBe(report.findings.some((item) => item.severity === "critical"));
    const error: core.RunReportError | null = report.error;
    expect(error).toBeNull();
    expect(core.formatRunReportText(report)).toContain(core.SIMULATED_REPORT_LINE);
    expect(() => core.buildRunReport([], reportOptions)).toThrow(core.InputError);
  });

  it("exposes the GitHub App (P5): config status, webhook, App auth, review builder, poster, handler", async () => {
    for (const name of [
      "githubAppStatus",
      "verifyWebhookSignature",
      "parseWebhookEvent",
      "pullRequestTarget",
      "pullRequestLabel",
      "normalisePrivateKey",
      "createAppJwt",
      "createInstallationTokenProvider",
      "buildPullRequestReview",
      "commentableLines",
      "sanitizeMarkdown",
      "reviewMarker",
      "hasReviewMarker",
      "foldCommentsIntoBody",
      "postPullRequestReview",
      "appReviewClaimKey",
      "appReviewQuotaKey",
      "handleAppReview",
    ]) {
      expect(typeof core[name as keyof typeof core], name).toBe("function");
    }
    // Still no filesystem source in the barrel (P5-plan-01).
    for (const name of ["createLocalSource", "LOCAL_SOURCE_REF", "LOCAL_IGNORED_DIRS", "LOCAL_MAX_FILES"]) {
      expect(name in core, name).toBe(false);
    }
    expect(core.GITHUB_APP_REQUIRED_VARS).toEqual([
      "GITHUB_APP_ID",
      "GITHUB_APP_PRIVATE_KEY",
      "GITHUB_APP_WEBHOOK_SECRET",
    ]);
    expect(core.DEFAULT_GITHUB_APP_REVIEW_MODE).toBe("single-agent");
    expect(core.DEFAULT_GITHUB_APP_DAILY_LIMIT).toBe(20);
    expect(core.MIN_MCP_AUTH_TOKEN_LENGTH).toBe(32);
    expect(core.MAX_WEBHOOK_BODY_BYTES).toBe(1_048_576);
    expect(core.WEBHOOK_REVIEW_ACTIONS).toEqual(["opened", "synchronize"]);
    expect(core.INSTALLATION_TOKEN_PERMISSIONS).toEqual({
      contents: "read",
      pull_requests: "write",
      metadata: "read",
    });
    expect(core.MAX_REVIEW_BODY_CHARS).toBe(60_000);
    expect(core.MAX_INLINE_COMMENTS).toBe(30);
    expect(core.SIMULATED_REVIEW_BANNER).toContain("Simulated review");
    expect(core.BOT_LOGIN_PATTERN.test("codereview-ai[bot]")).toBe(true);
    expect(core.REVIEW_LIST_PAGE_SIZE).toBe(100);
    expect(core.APP_REVIEW_CLAIM_TTL_SECONDS).toBe(7 * 24 * 60 * 60);
    expect(core.APP_REVIEW_QUOTA_TTL_SECONDS).toBe(2 * 24 * 60 * 60);
    for (const message of [
      core.APP_CREDENTIALS_REJECTED_MESSAGE,
      core.APP_NOT_INSTALLED_MESSAGE,
      core.POST_REVIEW_REJECTED_MESSAGE,
      core.APP_SLUG_RESPONSE_INVALID_MESSAGE,
      core.APP_REVIEW_EVENT_INVALID_MESSAGE,
    ]) {
      expect(message.length).toBeGreaterThan(0);
    }

    // Zero secrets: the App reports itself unconfigured and the orchestrator skips without touching the store.
    const config: core.CoreConfig = core.getConfig({});
    const status: core.GithubAppStatus = core.githubAppStatus(config);
    expect(status).toEqual({ configured: false, missing: [...core.GITHUB_APP_REQUIRED_VARS] });
    const appConfig: core.GithubAppConfig = config.githubApp;
    expect(appConfig).toMatchObject({ reviewMode: "single-agent", dailyLimit: 20 });
    const mcp: core.McpConfig = config.mcp;
    expect(mcp).toEqual({ authToken: null, authTokenInvalid: false });

    const pingEvent: core.WebhookEvent = core.parseWebhookEvent("ping", {});
    expect(pingEvent).toEqual({ type: "ping" });
    expect(await core.verifyWebhookSignature("secret-value", "{}", null)).toBe(false);
    const event: core.PullRequestWebhookEvent = {
      type: "pull_request",
      action: "opened",
      installationId: 1,
      owner: "octo-org",
      repo: "hello-world",
      number: 7,
      headSha: "a".repeat(40),
      private: false,
      draft: false,
    };
    expect(core.pullRequestLabel(event)).toBe("octo-org/hello-world#7");
    expect(core.appReviewClaimKey(event)).toBe(`ghapp:pr:1:octo-org/hello-world#7:${"a".repeat(40)}`);
    const store = core.createMemoryStore();
    const log = { info: () => {}, warn: () => {}, error: () => {} };
    const deps: core.AppReviewDeps = { config, store, log };
    const result: core.AppReviewResult = await core.handleAppReview(event, deps);
    expect(result).toEqual({ status: "skipped", reason: "not_configured" });
    expect(await store.get(core.appReviewClaimKey(event))).toBeNull();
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
