/**
 * The stdio MCP server driven in-process over PassThrough streams: raw JSON-RPC lines for the wire checks, the SDK
 * `Client` over the same streams for tool calls. Mock provider, bundled demo recordings and recorded GitHub fixtures
 * only: no network, no keys, no spawned process.
 */
import { PassThrough, type Readable, type Writable } from "node:stream";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { CallToolResult, JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ConfigError, getBundledRecording, type Env, type LLMProvider } from "@/core";
import notFoundJson from "@/core/github/__fixtures__/not-found.json";
import prJson from "@/core/github/__fixtures__/pr-1.json";
import repoJson from "@/core/github/__fixtures__/repo.json";
import { createFixtureFetch, type GitHubFixture } from "@/core/github/fixtures";

import { MCP_TOOL_NAMES, McpRunReportSchema, type McpRunReport } from "./server";
import {
  MOCK_PROVIDER_NOTICE,
  NO_GITHUB_TOKEN_NOTICE,
  startStdioServer,
  STDIO_LOG_PREFIX,
  STOPPED_MESSAGE,
  type StdioServerHandle,
  type StdioServerOptions,
} from "./stdio";

const FIXTURES = [prJson, repoJson, notFoundJson] as GitHubFixture[];
const PR_URL = "https://github.com/lawry98/codereview-ai/pull/1";
const DEMO_ID = "demo-ts-sql-injection";
/** Zero-secret configuration: no AI key, no GitHub token, memory store, no sandbox detection. */
const ZERO_SECRET_ENV: Env = { SANDBOX_PROVIDER: "off" };
/** Configured secrets that match no key-shaped pattern, so only `secretValues(config)` can redact them. */
const GITHUB_SECRET = ["stdio", "github", "value", "Hk4Lm7Np2Qr9"].join("-");
const ANTHROPIC_SECRET = ["stdio", "anthropic", "value", "Bv5Cx8Dz3Fw6"].join("-");

const CONSOLE_LOG = console.log;
const CONSOLE_DIR = console.dir;

interface Harness {
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  /** Everything written to stdout so far. */
  out: () => string;
  /** Everything written to stderr so far. */
  err: () => string;
}

const handles: StdioServerHandle[] = [];
const clients: Client[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  await Promise.all(handles.splice(0).map((handle) => handle.close()));
  // Every test leaves `console` as it found it.
  expect(console.log).toBe(CONSOLE_LOG);
  expect(console.dir).toBe(CONSOLE_DIR);
});

function harness(): Harness {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const outChunks: string[] = [];
  const errChunks: string[] = [];
  stdout.on("data", (chunk: Buffer) => outChunks.push(chunk.toString("utf8")));
  stderr.on("data", (chunk: Buffer) => errChunks.push(chunk.toString("utf8")));
  return { stdin, stdout, stderr, out: () => outChunks.join(""), err: () => errChunks.join("") };
}

async function start(
  h: Harness,
  extra: Partial<Pick<StdioServerOptions, "env" | "fetch" | "createProvider">> = {},
): Promise<StdioServerHandle> {
  const handle = await startStdioServer({
    stdin: h.stdin,
    stdout: h.stdout,
    stderr: h.stderr,
    env: ZERO_SECRET_ENV,
    ...extra,
  });
  handles.push(handle);
  return handle;
}

/** stdout as JSON-RPC messages; fails unless every line is one JSON-RPC 2.0 message. */
function stdoutMessages(h: Harness): Array<Record<string, unknown>> {
  const text = h.out();
  if (text === "") return [];
  expect(text.endsWith("\n")).toBe(true);
  return text
    .slice(0, -1)
    .split("\n")
    .map((line) => {
      const message = JSON.parse(line) as Record<string, unknown>;
      expect(message.jsonrpc).toBe("2.0");
      return message;
    });
}

function writeLine(h: Harness, message: Record<string, unknown>): void {
  h.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
}

async function responseTo(h: Harness, id: number): Promise<Record<string, unknown>> {
  return vi.waitFor(() => {
    const response = stdoutMessages(h).find((message) => message.id === id);
    if (response === undefined) throw new Error(`no response to ${id} yet`);
    return response;
  });
}

/** An SDK client transport over the server's stdout (read) and stdin (write), framed like `StdioClientTransport`. */
class StreamClientTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  private readonly buffer = new ReadBuffer();

  constructor(
    private readonly input: Readable,
    private readonly output: Writable,
  ) {}

  private readonly onData = (chunk: Buffer) => {
    this.buffer.append(chunk);
    for (let message = this.buffer.readMessage(); message !== null; message = this.buffer.readMessage()) {
      this.onmessage?.(message);
    }
  };

  async start(): Promise<void> {
    this.input.on("data", this.onData);
  }

  async send(message: JSONRPCMessage): Promise<void> {
    this.output.write(serializeMessage(message));
  }

  async close(): Promise<void> {
    this.input.off("data", this.onData);
    this.onclose?.();
  }
}

async function connectClient(h: Harness): Promise<Client> {
  const client = new Client({ name: "stdio-test", version: "0.0.0" });
  await client.connect(new StreamClientTransport(h.stdout, h.stdin));
  clients.push(client);
  // Listing first lets the client validate structured output against the tools' output schemas.
  await client.listTools();
  return client;
}

async function callTool(client: Client, name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  return (await client.callTool({ name, arguments: args })) as CallToolResult;
}

function reportOf(result: CallToolResult): McpRunReport {
  return McpRunReportSchema.parse(result.structuredContent);
}

function textOf(result: CallToolResult): string {
  const [item] = result.content;
  if (item?.type !== "text") throw new Error("expected a text item");
  return item.text;
}

describe("startStdioServer: protocol on stdout", () => {
  it("answers initialize and tools/list with JSON-RPC lines only: the three tools", async () => {
    const h = harness();
    await start(h);
    writeLine(h, {
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "raw", version: "0.0.0" } },
    });
    const initialized = await responseTo(h, 1);
    expect(initialized.result).toMatchObject({ serverInfo: { name: "codereview-ai" } });
    writeLine(h, { method: "notifications/initialized" });
    writeLine(h, { id: 2, method: "tools/list" });
    const listed = (await responseTo(h, 2)) as { result: { tools: Array<{ name: string }> } };
    expect(listed.result.tools.map((tool) => tool.name)).toEqual([...MCP_TOOL_NAMES]);
    // Exactly the two responses, and nothing of the diagnostics.
    expect(stdoutMessages(h).map((message) => message.id)).toEqual([1, 2]);
    expect(h.out()).not.toContain(STDIO_LOG_PREFIX);
  });

  it("labels the zero-secret Mock fallback as simulated on stderr", async () => {
    const h = harness();
    await start(h);
    const err = h.err();
    expect(err).toContain(`${STDIO_LOG_PREFIX}codereview-ai `);
    expect(err).toContain("provider: mock, simulated results");
    expect(err).toContain("store: memory, runs of this process only");
    expect(err).toContain(`${STDIO_LOG_PREFIX}${MOCK_PROVIDER_NOTICE}\n`);
    expect(err).toContain(`${STDIO_LOG_PREFIX}${NO_GITHUB_TOKEN_NOTICE}\n`);
    expect(h.out()).toBe("");
  });

  it("drops an unreadable stdin line with a fixed stderr line that does not quote it, and keeps serving", async () => {
    const h = harness();
    await start(h);
    const garbage = `not json ${GITHUB_SECRET}`;
    h.stdin.write(`${garbage}\n`);
    await vi.waitFor(() => expect(h.err()).toContain("A protocol message could not be handled (SyntaxError)."));
    expect(h.err()).not.toContain("not json");
    const client = await connectClient(h);
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(MCP_TOOL_NAMES.length);
    stdoutMessages(h);
  });
});

describe("startStdioServer: tools", () => {
  it("get_run returns a bundled demo recording, marked when it is simulated, without network", async () => {
    const simulated = getBundledRecording(DEMO_ID)?.simulated;
    expect(simulated).toBeTypeOf("boolean");
    const h = harness();
    const fetchSpy = vi.fn<typeof fetch>(createFixtureFetch(FIXTURES));
    await start(h, { env: { ...ZERO_SECRET_ENV, PUBLIC_BASE_URL: "https://codereview.example" }, fetch: fetchSpy });
    const client = await connectClient(h);
    const result = await callTool(client, "get_run", { id: DEMO_ID });
    expect(result.isError).toBeFalsy();
    const report = reportOf(result);
    expect(report.simulated).toBe(simulated);
    expect(report.status).toBe("done");
    expect(report.shareId).toBe(DEMO_ID);
    // A memory store's runs could never open in the web app at PUBLIC_BASE_URL, so no link is handed out.
    expect(report.shareUrl).toBeNull();
    expect(textOf(result).includes("SIMULATED")).toBe(simulated);
    expect(fetchSpy).not.toHaveBeenCalled();
    stdoutMessages(h);
  });

  it("routes console output during a call to stderr; stdout holds only JSON-RPC; get_run finds the run", async () => {
    const h = harness();
    const fixtureFetch = createFixtureFetch(FIXTURES);
    const noisyFetch: typeof fetch = (input, init) => {
      console.log("log-marker-1", { nested: "log-marker-2" });
      console.info("info-marker");
      console.debug("debug-marker");
      console.dir({ dir: "dir-marker" });
      console.warn("warn-marker");
      console.log("leaked", GITHUB_SECRET);
      return fixtureFetch(input, init);
    };
    await start(h, { env: { ...ZERO_SECRET_ENV, GITHUB_TOKEN: GITHUB_SECRET }, fetch: noisyFetch });
    const client = await connectClient(h);

    const result = await callTool(client, "review_pr", { url: PR_URL });
    expect(result.isError).toBeFalsy();
    const report = reportOf(result);
    expect(report.simulated).toBe(true);
    expect(report.label).toBe("lawry98/codereview-ai#1");
    expect(report.findings.length).toBeGreaterThan(0);
    expect(report.shareId).toEqual(expect.any(String));

    const err = h.err();
    for (const marker of ["log-marker-1", "log-marker-2", "info-marker", "debug-marker", "dir-marker", "warn-marker"]) {
      expect(err).toContain(marker);
      expect(h.out()).not.toContain(marker);
    }
    // Console output is redacted with the configured secrets too.
    expect(err).toContain("leaked [REDACTED]");
    expect(err).not.toContain(GITHUB_SECRET);
    expect(h.out()).not.toContain(GITHUB_SECRET);
    // The token is set, so no unauthenticated notice.
    expect(err).not.toContain(NO_GITHUB_TOKEN_NOTICE);

    // The memory store keeps runs of this process.
    const again = await callTool(client, "get_run", { id: report.shareId ?? "" });
    expect(again.isError).toBeFalsy();
    expect(reportOf(again).findings).toEqual(report.findings);

    const messages = stdoutMessages(h);
    expect(messages.length).toBeGreaterThanOrEqual(4);
  });

  it("never writes a configured AI key to stdout or stderr", async () => {
    const h = harness();
    await start(h, { env: { ...ZERO_SECRET_ENV, ANTHROPIC_API_KEY: ANTHROPIC_SECRET } });
    const client = await connectClient(h);
    await client.listTools();
    expect(h.err()).toContain("provider: anthropic, model: ");
    expect(h.err()).not.toContain("simulated");
    expect(h.err()).not.toContain(ANTHROPIC_SECRET);
    expect(h.out()).not.toContain(ANTHROPIC_SECRET);
  });
});

describe("startStdioServer: configuration errors", () => {
  it("AI_PROVIDER=anthropic without a key rejects, naming ANTHROPIC_API_KEY on stderr; stdout empty", async () => {
    const h = harness();
    await expect(
      startStdioServer({
        stdin: h.stdin,
        stdout: h.stdout,
        stderr: h.stderr,
        env: { ...ZERO_SECRET_ENV, AI_PROVIDER: "anthropic" },
      }),
    ).rejects.toBeInstanceOf(ConfigError);
    expect(h.err()).toContain(STDIO_LOG_PREFIX);
    expect(h.err()).toContain("ANTHROPIC_API_KEY");
    expect(h.out()).toBe("");
    // Nothing reads stdin after a failed start.
    expect(h.stdin.listenerCount("data")).toBe(0);
  });

  it("a provider factory that throws fails the start with a fixed message", async () => {
    const h = harness();
    const secretError = new Error(`boom ${ANTHROPIC_SECRET}`);
    await expect(
      start(h, {
        createProvider: () => {
          throw secretError;
        },
      }),
    ).rejects.toThrow("The MCP server could not start.");
    expect(h.err()).toBe(`${STDIO_LOG_PREFIX}The MCP server could not start.\n`);
    expect(h.out()).toBe("");
  });
});

describe("startStdioServer: shutdown", () => {
  it("close() ends cleanly: idempotent, console restored, stdin no longer read", async () => {
    const h = harness();
    const handle = await start(h);
    const client = await connectClient(h);
    expect(console.log).not.toBe(CONSOLE_LOG);
    const before = stdoutMessages(h).length;

    await handle.close();
    await handle.close();
    await handle.closed;
    expect(console.log).toBe(CONSOLE_LOG);
    expect(h.err().endsWith(`${STDIO_LOG_PREFIX}${STOPPED_MESSAGE}\n`)).toBe(true);
    expect(h.err().split(STOPPED_MESSAGE)).toHaveLength(2);

    writeLine(h, { id: 99, method: "tools/list" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(stdoutMessages(h)).toHaveLength(before);
    await client.close();
  });

  it("keepConsoleRouted (the bin) keeps console on stderr after close: late output never reaches stdout", async () => {
    const target = console as unknown as Record<string, unknown>;
    const originals = Object.fromEntries(Object.keys(target).map((name) => [name, target[name]]));
    try {
      const h = harness();
      const handle = await startStdioServer({
        stdin: h.stdin,
        stdout: h.stdout,
        stderr: h.stderr,
        env: ZERO_SECRET_ENV,
        keepConsoleRouted: true,
      });
      await handle.close();
      await handle.closed;
      expect(console.log).not.toBe(CONSOLE_LOG);

      console.log("late output of an aborted run");
      console.info("late info");
      expect(h.out()).toBe("");
      expect(h.err()).toContain("late output of an aborted run\n");
      expect(h.err()).toContain("late info\n");
    } finally {
      Object.assign(target, originals);
    }
  });

  it("stdin ending shuts the server down and aborts the in-flight review", async () => {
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
    const h = harness();
    const handle = await start(h, { fetch: createFixtureFetch(FIXTURES), createProvider: () => hanging });
    const client = await connectClient(h);
    const pending = callTool(client, "review_pr", { url: PR_URL });
    pending.catch(() => {});
    await providerCalled.promise;

    h.stdin.end();
    await handle.closed;
    await vi.waitFor(() => expect(seenSignal?.aborted).toBe(true));
    expect(console.log).toBe(CONSOLE_LOG);

    // The aborted call is never answered; the client gives up when it closes.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(stdoutMessages(h).some((message) => "result" in message && "content" in (message.result as object))).toBe(
      false,
    );
    await client.close();
    await expect(pending).rejects.toThrow();
  });
});
