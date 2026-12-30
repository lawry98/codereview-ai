/**
 * The MCP tool surface, in process: an SDK `Client` linked to the server by `InMemoryTransport.createLinkedPair()`,
 * the Mock provider and recorded GitHub fixtures (`createFixtureFetch`). No network, no transport server, no keys:
 * the configured secret is built at runtime.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult, Progress, Tool } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createMemoryStore,
  createMockProvider,
  getBundledRecording,
  getConfig,
  getRun,
  GITHUB_URL_ERROR_MESSAGE,
  INVALID_REVIEW_MODE_MESSAGE,
  MAX_GITHUB_URL_LENGTH,
  REDACTED,
  reviewTarget,
  runKey,
  SHARE_ID_PATTERN,
  SIMULATED_REPORT_LINE,
  type ChatResponse,
  type CoreConfig,
  type KeyValueStore,
  type LLMProvider,
  type SandboxProvider,
} from "@/core";
import notFoundJson from "@/core/github/__fixtures__/not-found.json";
import prJson from "@/core/github/__fixtures__/pr-1.json";
import repoJson from "@/core/github/__fixtures__/repo.json";
import { createFixtureFetch, type GitHubFixture } from "@/core/github/fixtures";

import packageJson from "../../package.json";
import {
  createCodeReviewMcpServer,
  MCP_SERVER_INSTRUCTIONS,
  MCP_SERVER_NAME,
  MCP_TOOL_NAMES,
  McpRunReportSchema,
  REVIEW_PR_KIND_MESSAGE,
  REVIEW_REPO_KIND_MESSAGE,
  RUN_ID_INPUT_MESSAGE,
  RUN_NOT_FOUND_MESSAGE,
  UNTRUSTED_FINDINGS_NOTE,
  type CodeReviewMcpDeps,
  type McpRunReport,
} from "./server";

const FIXTURES = [prJson, repoJson, notFoundJson] as GitHubFixture[];
const OWNER = "lawry98";
const REPO = "codereview-ai";
const HEAD_SHA = "a9c2f7f811d69645b124b4553b378d1f93051f39";
const PR_URL = `https://github.com/${OWNER}/${REPO}/pull/1`;
const REPO_URL = `https://github.com/${OWNER}/${REPO}/tree/${HEAD_SHA}`;
const MISSING_PR_URL = `https://github.com/${OWNER}/${REPO}/pull/999999`;
const DEMO_ID = "demo-ts-sql-injection";
const BASE_URL = "https://codereview.example";
/** A configured secret that matches no key-shaped pattern, so only `secretValues(config)` can redact it. */
const SECRET = ["mcp", "configured", "value", "Zq8Wx3Rt6Yp1"].join("-");

const CONFIG: CoreConfig = getConfig({ AI_PROVIDER: "mock" });
const SECRET_CONFIG: CoreConfig = getConfig({ AI_PROVIDER: "mock", ANTHROPIC_API_KEY: SECRET });

const openClients: Client[] = [];

afterEach(async () => {
  await Promise.all(openClients.splice(0).map((client) => client.close()));
});

interface Harness {
  client: Client;
  fetch: ReturnType<typeof vi.fn<typeof fetch>>;
  createProvider: ReturnType<typeof vi.fn<() => LLMProvider>>;
}

/** A connected client (tools already listed, so the client validates structured output against the schemas). */
async function connect(deps: Partial<CodeReviewMcpDeps> = {}): Promise<Harness> {
  const fetchSpy = vi.fn<typeof fetch>(createFixtureFetch(FIXTURES));
  const createProvider = vi.fn<() => LLMProvider>(() => createMockProvider());
  const server = createCodeReviewMcpServer({ config: CONFIG, store: null, fetch: fetchSpy, createProvider, ...deps });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "server-test", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  openClients.push(client);
  await client.listTools();
  return { client, fetch: fetchSpy, createProvider };
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown>,
  options?: { onprogress?: (progress: Progress) => void; signal?: AbortSignal },
): Promise<CallToolResult> {
  return (await client.callTool({ name, arguments: args }, undefined, options)) as CallToolResult;
}

function textOf(result: CallToolResult): string {
  expect(result.content).toHaveLength(1);
  const [item] = result.content;
  if (item?.type !== "text") throw new Error("expected one text item");
  return item.text;
}

function reportOf(result: CallToolResult): McpRunReport {
  return McpRunReportSchema.parse(result.structuredContent);
}

/** Findings of the same run driven directly through the engine (deterministic Mock + fixtures). */
async function engineFindings(url: string) {
  const outcome = await reviewTarget(
    { url },
    { provider: createMockProvider(), config: CONFIG, fetch: createFixtureFetch(FIXTURES) },
  );
  return outcome.result.findings;
}

/** A Mock-backed provider that echoes `secret` into every finding's issue and the final summary. */
function secretEchoingProvider(secret: string): LLMProvider {
  const mock = createMockProvider();
  const echo = (response: ChatResponse): ChatResponse => {
    const withSecret = (toolCall: ChatResponse["toolCalls"][number]) => {
      const field = toolCall.name === "finish" ? "summary" : toolCall.name === "report_finding" ? "issue" : null;
      if (field === null || typeof toolCall.input !== "object" || toolCall.input === null) return toolCall;
      const input = toolCall.input as Record<string, unknown>;
      return { ...toolCall, input: { ...input, [field]: `${String(input[field])} ${secret}` } };
    };
    return {
      ...response,
      toolCalls: response.toolCalls.map(withSecret),
      message: {
        ...response.message,
        content: response.message.content.map((part) =>
          part.type === "tool_call" ? { ...part, call: withSecret(part.call) } : part,
        ),
      },
    };
  };
  return {
    id: "mock",
    model: mock.model,
    simulated: true,
    chat: async (request, options) => echo(await mock.chat(request, options)),
    stream: (request, options) => mock.stream(request, options),
  };
}

/** A sandbox that records `create` calls; the Mock prover always declines, so nothing may create one. */
function recordingSandbox(): SandboxProvider & { creates: number } {
  return {
    kind: "docker",
    creates: 0,
    async create() {
      this.creates += 1;
      throw new Error("fake sandbox: create must not be called with the Mock prover");
    },
  };
}

describe("createCodeReviewMcpServer: server and tools/list", () => {
  it("names itself after the package and gives short instructions", async () => {
    const { client } = await connect();
    expect(client.getServerVersion()).toEqual({ name: MCP_SERVER_NAME, version: packageJson.version });
    expect(MCP_SERVER_NAME).toBe("codereview-ai");
    expect(client.getInstructions()).toBe(MCP_SERVER_INSTRUCTIONS);
    expect(MCP_SERVER_INSTRUCTIONS.length).toBeLessThan(800);
  });

  it("lists exactly the three tools with input, output schemas and read-only annotations", async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual([...MCP_TOOL_NAMES]);
    const byName = new Map<string, Tool>(tools.map((tool) => [tool.name, tool]));

    for (const name of ["review_pr", "review_repo"]) {
      const tool = byName.get(name);
      expect(tool?.inputSchema.required).toEqual(["url"]);
      expect(tool?.inputSchema.properties).toMatchObject({
        url: { type: "string", maxLength: MAX_GITHUB_URL_LENGTH },
        mode: { type: "string", enum: ["single-agent", "multi-agent"] },
      });
      expect(tool?.annotations).toEqual({ readOnlyHint: true, openWorldHint: true });
    }
    const getRunTool = byName.get("get_run");
    expect(getRunTool?.inputSchema.required).toEqual(["id"]);
    expect(getRunTool?.inputSchema.properties).toMatchObject({ id: { type: "string", maxLength: 64 } });
    expect(getRunTool?.annotations).toMatchObject({ readOnlyHint: true });

    for (const tool of tools) {
      expect(tool.description).toEqual(expect.stringContaining("simulated"));
      expect(tool.outputSchema?.type).toBe("object");
      expect(tool.outputSchema?.required).toEqual(
        expect.arrayContaining(["runId", "status", "simulated", "findings", "shareId", "shareUrl"]),
      );
    }
  });
});

describe("review_pr and review_repo", () => {
  it("review_pr returns a simulated report whose findings are the run's kept findings", async () => {
    const { client, fetch } = await connect();
    const result = await call(client, "review_pr", { url: PR_URL });

    expect(result.isError).toBeFalsy();
    const report = reportOf(result);
    expect(report).toMatchObject({
      v: 1,
      label: `${OWNER}/${REPO}#1`,
      status: "done",
      provider: "mock",
      simulated: true,
      mode: "single-agent",
      error: null,
      shareId: null,
      shareUrl: null,
    });
    expect(report.findings.length).toBeGreaterThan(0);
    expect(report.findings).toEqual(await engineFindings(PR_URL));
    expect(fetch).toHaveBeenCalled();

    const text = textOf(result);
    expect(text).toContain(SIMULATED_REPORT_LINE);
    expect(text).toContain(`Review: ${OWNER}/${REPO}#1`);
    expect(text.endsWith(UNTRUSTED_FINDINGS_NOTE)).toBe(true);
    expect(text).not.toContain("get_run");
  });

  it("saves the run with a store: shareId is a share id and get_run returns an equal report", async () => {
    const store = createMemoryStore();
    const { client } = await connect({ store });
    const result = await call(client, "review_pr", { url: PR_URL });
    const report = reportOf(result);

    expect(report.shareId).toMatch(SHARE_ID_PATTERN);
    expect(report.shareUrl).toBeNull();
    expect(textOf(result)).toContain(`Run id for get_run: ${report.shareId}`);

    const fetched = await call(client, "get_run", { id: report.shareId });
    expect(fetched.isError).toBeFalsy();
    expect(reportOf(fetched)).toEqual(report);
  });

  it("adds shareUrl only when both a store and a base URL exist", async () => {
    const withBoth = await connect({ store: createMemoryStore(), shareBaseUrl: `${BASE_URL}/` });
    const saved = reportOf(await call(withBoth.client, "review_pr", { url: PR_URL }));
    expect(saved.shareUrl).toBe(`${BASE_URL}/r/${saved.shareId}`);

    const baseOnly = await connect({ store: null, shareBaseUrl: BASE_URL });
    const result = await call(baseOnly.client, "review_pr", { url: PR_URL });
    expect(reportOf(result)).toMatchObject({ shareId: null, shareUrl: null });
    expect(textOf(result)).not.toContain(BASE_URL);
  });

  it("review_repo reviews the repository fixture", async () => {
    const { client } = await connect();
    const result = await call(client, "review_repo", { url: REPO_URL });
    expect(result.isError).toBeFalsy();
    const report = reportOf(result);
    expect(report).toMatchObject({ label: `${OWNER}/${REPO}@${HEAD_SHA}`, status: "done", simulated: true });
    expect(report.findings).toEqual(await engineFindings(REPO_URL));
  });

  it("a run that ends in error is an isError result that still carries the report", async () => {
    const store = createMemoryStore();
    const { client } = await connect({ store });
    const result = await call(client, "review_pr", { url: MISSING_PR_URL });
    expect(result.isError).toBe(true);
    const report = reportOf(result);
    expect(report).toMatchObject({ status: "error", provider: "mock", simulated: true, summary: null });
    expect(report.error?.code).toEqual(expect.any(String));
    expect(report.shareId).toMatch(SHARE_ID_PATTERN);
    expect(textOf(result)).toContain("Status: error");

    // Looking the failed run up succeeds: the report's status says error, the call itself is not an error.
    const fetched = await call(client, "get_run", { id: report.shareId });
    expect(fetched.isError).toBeFalsy();
    expect(reportOf(fetched)).toEqual(report);
  });

  it("multi-agent runs with the resolved sandbox; single-agent never resolves one", async () => {
    const sandbox = recordingSandbox();
    const resolveSandbox = vi.fn(async () => sandbox);
    const { client } = await connect({ resolveSandbox });

    const single = reportOf(await call(client, "review_pr", { url: PR_URL, mode: "single-agent" }));
    expect(single.mode).toBe("single-agent");
    expect(resolveSandbox).not.toHaveBeenCalled();

    const multi = await call(client, "review_pr", { url: PR_URL, mode: "multi-agent" });
    expect(multi.isError).toBeFalsy();
    expect(reportOf(multi)).toMatchObject({ mode: "multi-agent", status: "done", sandbox: "docker", simulated: true });
    expect(resolveSandbox).toHaveBeenCalledTimes(1);
    expect(sandbox.creates).toBe(0);
  });

  it("a sandbox that cannot be resolved only means no proofs", async () => {
    const { client } = await connect({ resolveSandbox: () => Promise.reject(new Error("detection failed")) });
    const result = await call(client, "review_repo", { url: REPO_URL, mode: "multi-agent" });
    expect(reportOf(result)).toMatchObject({ mode: "multi-agent", status: "done", sandbox: "off" });
  });

  it("sends a progress notification per step when the call carries a progress token", async () => {
    const { client } = await connect();
    const updates: Progress[] = [];
    const result = await call(client, "review_pr", { url: PR_URL }, { onprogress: (update) => updates.push(update) });
    expect(result.isError).toBeFalsy();
    expect(updates.length).toBeGreaterThan(0);
    expect(updates.map((update) => update.progress)).toEqual(updates.map((_, index) => index + 1));
    for (const update of updates) expect(update.message).toEqual(expect.any(String));
  });

  it("aborts the run when the client cancels the call", async () => {
    let seenSignal: AbortSignal | undefined;
    const providerCalled = Promise.withResolvers<void>();
    const hanging: LLMProvider = {
      id: "mock",
      model: "hanging-model",
      simulated: true,
      chat: (_request, options) =>
        new Promise((_resolve, reject) => {
          seenSignal = options?.signal;
          providerCalled.resolve();
          seenSignal?.addEventListener("abort", () => reject(seenSignal?.reason), { once: true });
        }),
      stream: () => {
        throw new Error("not used");
      },
    };
    const store = createMemoryStore();
    const setSpy = vi.spyOn(store, "set");
    const { client } = await connect({ createProvider: () => hanging, store });
    const controller = new AbortController();
    const pending = call(client, "review_pr", { url: PR_URL }, { signal: controller.signal });
    await providerCalled.promise;
    controller.abort();
    await expect(pending).rejects.toThrow();
    await vi.waitFor(() => expect(seenSignal?.aborted).toBe(true));
    expect(setSpy).not.toHaveBeenCalled();
  });
});

/** The recorded fixtures with a repository that only some people can read. */
function privateFixtures(visibility = "private"): GitHubFixture[] {
  return structuredClone(FIXTURES).map((fixture) => {
    for (const entry of fixture.entries) {
      const body = entry.body as { base?: { repo?: object } } | undefined;
      if (body?.base?.repo) Object.assign(body.base.repo, { private: true, visibility });
      else if (entry.path === `/repos/${OWNER}/${REPO}` && body) Object.assign(body, { private: true, visibility });
    }
    return fixture;
  });
}

describe("private repositories and the reviewed source", () => {
  it("a local server reviews a private repository and saves no diff of it", async () => {
    for (const [tool, url] of [
      ["review_pr", PR_URL],
      ["review_repo", REPO_URL],
    ]) {
      const store = createMemoryStore();
      const { client } = await connect({ store, fetch: createFixtureFetch(privateFixtures()) });
      const report = reportOf(await call(client, tool, { url }));
      expect(report.status).toBe("done");
      expect(report.findings).toEqual(await engineFindings(url));
      const saved = await getRun(report.shareId!, { store });
      expect(saved?.events.at(-1)?.type).toBe("done");
      expect(saved).not.toHaveProperty("source");
    }
  });

  it("publicOnly answers the same for a private, an internal, a forbidden and a missing repository", async () => {
    const forbidden = structuredClone(FIXTURES);
    for (const { entries } of forbidden) {
      for (const entry of entries) {
        if (entry.path.endsWith("/pulls/1") || entry.path === `/repos/${OWNER}/${REPO}`) {
          Object.assign(entry, { status: 403, body: { message: "Resource protected by organization SAML enforcement." } });
        }
      }
    }
    const missing = structuredClone(forbidden);
    for (const { entries } of missing) {
      for (const entry of entries) if (entry.status === 403) Object.assign(entry, { status: 404, body: { message: "Not Found" } });
    }
    for (const [tool, url] of [
      ["review_pr", PR_URL],
      ["review_repo", REPO_URL],
    ]) {
      const answers: string[] = [];
      for (const fixtures of [missing, privateFixtures(), privateFixtures("internal"), forbidden]) {
        const fetchSpy = vi.fn<typeof fetch>(createFixtureFetch(fixtures));
        const { client } = await connect({ publicOnly: true, fetch: fetchSpy });
        const result = await call(client, tool, { url });
        expect(result.isError).toBe(true);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        const { runId, durationMs, ...report } = reportOf(result);
        expect(runId).toBeTruthy();
        expect(durationMs === null || durationMs >= 0).toBe(true);
        expect(report.error).toMatchObject({ code: "source_not_found" });
        answers.push(JSON.stringify(report));
      }
      expect(new Set(answers).size).toBe(1);
    }
  });

  it("says in the descriptions when only public repositories are reviewed", async () => {
    const descriptions = async (deps: Partial<CodeReviewMcpDeps>) => {
      const { tools } = await (await connect(deps)).client.listTools();
      return tools.map((tool) => tool.description?.includes("Public repositories only."));
    };
    expect(await descriptions({ publicOnly: true })).toEqual([true, true, false]);
    expect(await descriptions({})).toEqual([false, false, false]);
  });

  it("saves the diff of a public pull request for the share link, redacted, and puts none of it into its answer", async () => {
    const fixtures = structuredClone(FIXTURES);
    for (const { entries } of fixtures) {
      for (const entry of entries) {
        if (!entry.path.includes("/pulls/1/files")) continue;
        for (const file of entry.body as Array<{ patch: string }>) file.patch += `\n+const marker = "only-in-the-patch ${SECRET}";`;
      }
    }
    const store = createMemoryStore();
    const { client } = await connect({ config: SECRET_CONFIG, store, fetch: createFixtureFetch(fixtures), publicOnly: true });
    const result = await call(client, "review_pr", { url: PR_URL });
    const saved = await getRun(reportOf(result).shareId!, { store });
    expect(saved?.source).toMatchObject({ headSha: HEAD_SHA, title: "Move to claude-opus-5-5 so reviews work again" });
    expect(saved?.source?.files).toHaveLength(3);
    for (const file of saved?.source?.files ?? []) {
      expect(file.patch?.endsWith(`+const marker = "only-in-the-patch ${REDACTED}";`)).toBe(true);
    }
    expect(JSON.stringify(result)).not.toContain("only-in-the-patch");
    const again = await call(client, "get_run", { id: reportOf(result).shareId });
    expect(JSON.stringify(again)).not.toContain("only-in-the-patch");
  });
});

describe("input validation and beforeReview", () => {
  const INVALID_CASES: Array<{ name: string; tool: string; args: Record<string, unknown>; message: string }> = [
    {
      name: "a repository URL to review_pr",
      tool: "review_pr",
      args: { url: REPO_URL },
      message: REVIEW_PR_KIND_MESSAGE,
    },
    { name: "a PR URL to review_repo", tool: "review_repo", args: { url: PR_URL }, message: REVIEW_REPO_KIND_MESSAGE },
    {
      name: "a non-GitHub URL",
      tool: "review_pr",
      args: { url: "https://gitlab.example/private-group/hidden-project/-/merge_requests/7" },
      message: GITHUB_URL_ERROR_MESSAGE,
    },
    {
      name: "a local path",
      tool: "review_repo",
      args: { url: "/home/someone/private-checkout" },
      message: GITHUB_URL_ERROR_MESSAGE,
    },
    { name: "a missing url", tool: "review_pr", args: {}, message: GITHUB_URL_ERROR_MESSAGE },
    {
      name: "a URL over the length cap",
      tool: "review_repo",
      args: { url: `https://github.com/${OWNER}/${"r".repeat(MAX_GITHUB_URL_LENGTH)}` },
      message: GITHUB_URL_ERROR_MESSAGE,
    },
    {
      name: "a bad mode",
      tool: "review_pr",
      args: { url: PR_URL, mode: "hyper-turbo-mode" },
      message: INVALID_REVIEW_MODE_MESSAGE,
    },
  ];

  it.each(INVALID_CASES)("$name -> isError with a fixed message, nothing run", async ({ tool, args, message }) => {
    const beforeReview = vi.fn(async () => ({ ok: true as const }));
    const { client, fetch, createProvider } = await connect({ beforeReview });
    const result = await call(client, tool, args);

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    const text = textOf(result);
    expect(text).toContain(message);
    for (const value of Object.values(args)) {
      if (typeof value === "string" && value !== PR_URL && value !== REPO_URL) expect(text).not.toContain(value);
    }
    expect(text).not.toMatch(/hidden-project|private-checkout|hyper-turbo|rrrrrrrr|\bat\s+\S+\.ts:\d+/);
    expect(beforeReview).not.toHaveBeenCalled();
    expect(createProvider).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("wrong-kind messages are exactly the fixed text", async () => {
    const { client } = await connect();
    expect(textOf(await call(client, "review_pr", { url: REPO_URL }))).toBe(REVIEW_PR_KIND_MESSAGE);
    expect(textOf(await call(client, "review_repo", { url: PR_URL }))).toBe(REVIEW_REPO_KIND_MESSAGE);
    expect(textOf(await call(client, "review_pr", { url: "https://example.com/a/b" }))).toBe(GITHUB_URL_ERROR_MESSAGE);
  });

  it("a beforeReview refusal is a tool error with its message: no fetch, no provider", async () => {
    const message = "The demo credits for today are used up.";
    const beforeReview = vi.fn(async () => ({ ok: false as const, message }));
    const { client, fetch, createProvider } = await connect({ beforeReview });
    const result = await call(client, "review_pr", { url: PR_URL });
    expect(result).toEqual({ content: [{ type: "text", text: message }], isError: true });
    expect(beforeReview).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
    expect(createProvider).not.toHaveBeenCalled();
  });

  it("a throwing beforeReview or provider factory is a generic tool error without its message", async () => {
    const leaky = "internal detail that must not leak";
    const throwingHook = await connect({ beforeReview: () => Promise.reject(new Error(leaky)) });
    const hookResult = await call(throwingHook.client, "review_pr", { url: PR_URL });
    expect(hookResult.isError).toBe(true);
    expect(textOf(hookResult)).not.toContain(leaky);
    expect(throwingHook.fetch).not.toHaveBeenCalled();

    const throwingProvider = await connect({
      createProvider: () => {
        throw new Error(leaky);
      },
    });
    const providerResult = await call(throwingProvider.client, "review_repo", { url: REPO_URL });
    expect(providerResult.isError).toBe(true);
    expect(textOf(providerResult)).not.toContain(leaky);
    expect(throwingProvider.fetch).not.toHaveBeenCalled();
  });

  it("beforeReview runs once per review and never for get_run or invalid input", async () => {
    const beforeReview = vi.fn(async () => ({ ok: true as const }));
    const { client } = await connect({ beforeReview, store: createMemoryStore() });

    await call(client, "review_pr", { url: PR_URL });
    expect(beforeReview).toHaveBeenCalledTimes(1);
    await call(client, "review_repo", { url: REPO_URL });
    expect(beforeReview).toHaveBeenCalledTimes(2);

    await call(client, "review_pr", { url: REPO_URL });
    await call(client, "review_repo", { url: PR_URL, mode: "nope" });
    await call(client, "get_run", { id: DEMO_ID });
    await call(client, "get_run", { id: "AAAAAAAAAAAAAAAAAAAAAA" });
    expect(beforeReview).toHaveBeenCalledTimes(2);
  });
});

describe("get_run", () => {
  it("returns a bundled demo-<slug> recording without a store, simulated or not", async () => {
    const recording = getBundledRecording(DEMO_ID);
    const done = recording?.events.at(-1);
    if (!recording || done?.type !== "done") throw new Error("the bundled recording has no result");
    const { client, fetch } = await connect({ store: null, shareBaseUrl: BASE_URL });
    const result = await call(client, "get_run", { id: DEMO_ID });
    expect(result.isError).toBeFalsy();
    const report = reportOf(result);
    expect(report).toMatchObject({
      status: "done",
      simulated: recording.simulated,
      label: "demo/ts-sql-injection",
      shareId: DEMO_ID,
      shareUrl: `${BASE_URL}/r/${DEMO_ID}`,
    });
    expect(report.findings).toHaveLength(done.findingCount);
    const text = textOf(result);
    expect(text.includes(SIMULATED_REPORT_LINE)).toBe(recording.simulated);
    expect(text).toContain(`Share link: ${BASE_URL}/r/${DEMO_ID}`);
    expect(text.endsWith(UNTRUSTED_FINDINGS_NOTE)).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("unknown ids are 'No run found for that id.' with or without a store", async () => {
    for (const store of [null, createMemoryStore()]) {
      const { client } = await connect({ store });
      for (const id of ["AAAAAAAAAAAAAAAAAAAAAA", "demo-no-such-example", "x"]) {
        const result = await call(client, "get_run", { id });
        expect(result).toEqual({ content: [{ type: "text", text: RUN_NOT_FOUND_MESSAGE }], isError: true });
      }
    }
  });

  it("rejects malformed ids with a fixed message that does not echo them", async () => {
    const { client } = await connect({ store: createMemoryStore() });
    for (const id of ["../../etc/passwd", "a".repeat(65), "has space"]) {
      const result = await call(client, "get_run", { id });
      expect(result.isError).toBe(true);
      const text = textOf(result);
      expect(text).toContain(RUN_ID_INPUT_MESSAGE);
      expect(text).not.toContain(id);
    }
    const missing = await call(client, "get_run", {});
    expect(missing.isError).toBe(true);
    expect(textOf(missing)).toContain(RUN_ID_INPUT_MESSAGE);
  });

  it("a failing store is a fixed tool error", async () => {
    const store: KeyValueStore = {
      ...createMemoryStore(),
      get: () => Promise.reject(new Error("store connection string with credentials")),
    };
    const { client } = await connect({ store });
    const result = await call(client, "get_run", { id: "AAAAAAAAAAAAAAAAAAAAAA" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).not.toContain("credentials");
  });
});

describe("secret redaction", () => {
  it("a provider echoing a configured secret: output, text and the stored run show only [REDACTED]", async () => {
    const store = createMemoryStore();
    const { client } = await connect({
      config: SECRET_CONFIG,
      store,
      createProvider: () => secretEchoingProvider(SECRET),
    });
    const updates: Progress[] = [];
    const result = await call(client, "review_pr", { url: PR_URL }, { onprogress: (update) => updates.push(update) });

    expect(result.isError).toBeFalsy();
    const report = reportOf(result);
    expect(report.summary).toContain(REDACTED);
    expect(report.findings.length).toBeGreaterThan(0);
    for (const finding of report.findings) expect(finding.issue).toContain(REDACTED);
    expect(textOf(result)).toContain(REDACTED);
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(JSON.stringify(updates)).not.toContain(SECRET);

    const stored = await store.get(runKey(report.shareId ?? ""));
    expect(stored).not.toBeNull();
    expect(JSON.stringify(stored)).toContain(REDACTED);
    expect(JSON.stringify(stored)).not.toContain(SECRET);

    const fetched = await call(client, "get_run", { id: report.shareId });
    expect(JSON.stringify(fetched)).not.toContain(SECRET);
    expect(reportOf(fetched)).toEqual(report);
  });

  it("answers the same whether or not a text ends in the start of a configured secret", async () => {
    const answer = async (text: string) => {
      const store = createMemoryStore();
      const createProvider = () => secretEchoingProvider(text);
      const { client } = await connect({ config: SECRET_CONFIG, store, createProvider });
      const result = await call(client, "review_pr", { url: PR_URL });
      const { shareId, findings, summary } = reportOf(result);
      const stored = (await store.get(runKey(shareId ?? ""))) as { events: { finding?: unknown }[] };
      const saved = stored.events.map((event) => event.finding);
      return JSON.stringify({ findings, summary, saved }).replaceAll(text, "<text>");
    };
    for (const length of [8, 20, SECRET.length - 1]) {
      const start = SECRET.slice(0, length);
      expect(await answer(start), `${length} characters`).toBe(await answer(`${start.slice(0, -1)}#`));
    }
  });
});
