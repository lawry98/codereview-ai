/**
 * The stdio MCP server for Claude Desktop, Claude Code and other local MCP clients (P5-plan-12, -14): the tools of
 * `server.ts` over the SDK's `StdioServerTransport`, configured from the user's own environment.
 *
 * stdout carries JSON-RPC and nothing else: before anything else runs, every `console` method is routed to `stderr`
 * (redacted, and restored on shutdown), and the server's own diagnostics are written to `stderr` with fixed texts
 * that never hold a secret value, a tool input or an error message from a dependency.
 *
 * Configuration is `getConfig(env)`: the provider key (`ANTHROPIC_API_KEY` / `OPENAI_API_KEY`, `AI_PROVIDER`),
 * `GITHUB_TOKEN` and the store (memory by default, so `get_run` finds runs of this process; Upstash when configured).
 * With no AI key the Mock provider answers, and both stderr and every tool result say the results are simulated.
 * The user runs on their own keys, so there are no credits (no `beforeReview`).
 *
 * Shutdown: stdin ending or closing, stdout failing (the client went away) or `close()` close the server, which
 * aborts every in-flight review through its request signal; the bin maps SIGINT and SIGTERM to `close()`.
 */
import { Console } from "node:console";
import { Writable, type Readable } from "node:stream";

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import {
  ConfigError,
  createProvider,
  getConfig,
  getStore,
  redactText,
  resolveSandbox,
  secretValues,
  type CoreConfig,
  type Env,
  type KeyValueStore,
  type LLMProvider,
  type SandboxProvider,
  type SecretList,
} from "@/core";

import { createCodeReviewMcpServer, MCP_SERVER_NAME, MCP_SERVER_VERSION } from "./server";

/** Prefix of every diagnostic line this server writes to stderr. */
export const STDIO_LOG_PREFIX = "codereview-mcp: ";

/** The largest message a client may send on stdin; the tools take at most two short strings (SDK default 10 MB). */
export const MAX_STDIN_MESSAGE_BYTES = 1024 * 1024;

export const MOCK_PROVIDER_NOTICE =
  "Using the Mock provider: results are simulated (pattern heuristics, not an AI review). Set ANTHROPIC_API_KEY or " +
  "OPENAI_API_KEY in the MCP server's environment for a real review.";
export const NO_GITHUB_TOKEN_NOTICE =
  "GITHUB_TOKEN is not set: only public repositories can be reviewed, under GitHub's lower unauthenticated rate limit.";
export const STARTUP_FAILED_MESSAGE = "The MCP server could not start.";
export const TRANSPORT_ERROR_MESSAGE = "A protocol message could not be handled";
export const STOPPED_MESSAGE = "Stopped.";

/** The `console` methods that would write to stdout (or to the process stderr) and are routed to `stderr` instead. */
const CONSOLE_METHODS = [
  "log",
  "info",
  "debug",
  "warn",
  "error",
  "trace",
  "dir",
  "dirxml",
  "table",
  "group",
  "groupCollapsed",
  "groupEnd",
  "count",
  "countReset",
  "time",
  "timeEnd",
  "timeLog",
  "assert",
] as const;

export interface StdioServerOptions {
  /** Where JSON-RPC messages arrive (`process.stdin` in the bin). */
  stdin: Readable;
  /** Where JSON-RPC messages go, and nothing else (`process.stdout` in the bin). */
  stdout: Writable;
  /** Diagnostics and every `console` call (`process.stderr` in the bin). */
  stderr: Writable;
  /** The configuration source (`process.env` in the bin). */
  env: Env;
  /** GitHub fetch; tests inject recorded fixtures. Defaults to the global fetch. */
  fetch?: typeof fetch;
  /** Provider factory; tests inject scripted providers. Defaults to `createProvider({ config })`. */
  createProvider?: () => LLMProvider;
  /**
   * Keep `console` routed to `stderr` after shutdown instead of restoring it (the bin: aborted work that unwinds
   * before the process exits must not write to stdout either). Default false (tests and embedders get it back).
   */
  keepConsoleRouted?: boolean;
}

export interface StdioServerHandle {
  /** Closes the server (in-flight reviews are aborted), restores `console` unless `keepConsoleRouted`. Idempotent. */
  close(): Promise<void>;
  /** Settles once the server has shut down, for any reason (stdin ended, stdout failed, `close()`). Never rejects. */
  readonly closed: Promise<void>;
}

/**
 * Starts the MCP server on `stdin`/`stdout`. Rejects, with only a fixed or variable-naming message on `stderr` and
 * nothing on `stdout`, when the configuration is invalid (`ConfigError`, rethrown) or the server cannot start.
 */
export async function startStdioServer(options: StdioServerOptions): Promise<StdioServerHandle> {
  const { stdin, stdout, stderr } = options;
  // Known key patterns are redacted from the start; the configured values once the configuration is read.
  let secrets: SecretList = [];
  const log = (message: string) => {
    stderr.write(redactText(`${STDIO_LOG_PREFIX}${message}\n`, secrets));
  };
  const restoreConsole = routeConsoleTo(stderr, () => secrets);

  let setup: Setup;
  try {
    setup = setUp(options);
  } catch (error) {
    restoreConsole();
    log(error instanceof ConfigError ? error.message : STARTUP_FAILED_MESSAGE);
    throw error instanceof ConfigError ? error : new Error(STARTUP_FAILED_MESSAGE);
  }
  const { config, store, provider } = setup;
  secrets = secretValues(config);

  const server = createCodeReviewMcpServer({
    config,
    store,
    createProvider: options.createProvider,
    resolveSandbox: () => sandboxFor(config),
    // A memory store lives and dies with this process, so the web app at PUBLIC_BASE_URL could never open its links.
    shareBaseUrl: config.store.kind === "memory" ? null : config.publicBaseUrl,
    fetch: options.fetch,
  });
  const transport = new StdioServerTransport(stdin, stdout, { maxBufferSize: MAX_STDIN_MESSAGE_BYTES });

  const done = Promise.withResolvers<void>();
  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return done.promise;
    shuttingDown = true;
    stdin.off("end", onInputEnd);
    stdin.off("close", onInputEnd);
    try {
      // Closing the protocol aborts the signal of every request still running, so in-flight reviews stop.
      await server.close();
    } catch {
      // Already closed.
    }
    if (!options.keepConsoleRouted) restoreConsole();
    log(STOPPED_MESSAGE);
    done.resolve();
  };
  const onInputEnd = () => void shutdown();

  // Only the error's class name is printed: a parse error's message can quote the client's input.
  server.server.onerror = (error) => log(`${TRANSPORT_ERROR_MESSAGE} (${errorName(error)}).`);
  // The transport closes itself on an oversized message.
  server.server.onclose = onInputEnd;
  stdin.on("end", onInputEnd);
  stdin.on("close", onInputEnd);
  // The client went away (EPIPE): nothing can be answered any more. Kept after shutdown so late errors stay handled.
  stdout.on("error", onInputEnd);

  try {
    await server.connect(transport);
  } catch {
    await shutdown();
    log(STARTUP_FAILED_MESSAGE);
    throw new Error(STARTUP_FAILED_MESSAGE);
  }

  log(
    `${MCP_SERVER_NAME} ${MCP_SERVER_VERSION} ready on stdio (provider: ${provider.id}${
      provider.simulated ? ", simulated results" : `, model: ${provider.model}`
    }; store: ${config.store.kind === "memory" ? "memory, runs of this process only" : config.store.kind}).`,
  );
  if (provider.simulated) log(MOCK_PROVIDER_NOTICE);
  if (config.github.token === null) log(NO_GITHUB_TOKEN_NOTICE);

  return { close: shutdown, closed: done.promise };
}

interface Setup {
  config: CoreConfig;
  store: KeyValueStore;
  provider: LLMProvider;
}

/** Configuration, store and a first provider: a provider that cannot be built fails at startup, not on each call. */
function setUp(options: StdioServerOptions): Setup {
  const config = getConfig(options.env);
  const store = getStore(config);
  const provider = options.createProvider ? options.createProvider() : createProvider({ config });
  return { config, store, provider };
}

/** An error's class name when it looks like one (never its message), else "Error". */
function errorName(error: unknown): string {
  const name = error instanceof Error ? error.name : "";
  return /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(name) ? name : "Error";
}

/** The sandbox for multi-agent proofs, or null (none available, or detection failed). */
async function sandboxFor(config: CoreConfig): Promise<SandboxProvider | null> {
  const availability = await resolveSandbox(config).catch(() => null);
  return availability?.available ? availability.provider : null;
}

/**
 * Points every stdout-writing (and stderr-writing) `console` method at `stderr`, each line passed through
 * `redactText` with the current secrets. Returns the function that puts the original methods back.
 */
function routeConsoleTo(stderr: Writable, secrets: () => SecretList): () => void {
  const sink = new Writable({
    decodeStrings: false,
    write(chunk: string | Buffer, _encoding, callback) {
      stderr.write(redactText(typeof chunk === "string" ? chunk : chunk.toString("utf8"), secrets()));
      callback();
    },
  });
  const routed = new Console({ stdout: sink, stderr: sink, colorMode: false });
  const target = console as unknown as Record<string, unknown>;
  const source = routed as unknown as Record<string, unknown>;
  const originals = new Map<string, unknown>();
  for (const method of CONSOLE_METHODS) {
    originals.set(method, target[method]);
    target[method] = source[method];
  }
  let restored = false;
  return () => {
    if (restored) return;
    restored = true;
    for (const [method, original] of originals) {
      // Only undo our own routing: something that replaced a method after us keeps its replacement.
      if (target[method] === source[method]) target[method] = original;
    }
  };
}
