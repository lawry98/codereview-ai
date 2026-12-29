/**
 * POST /api/mcp end to end: Web `Request`s into the route handler (and the SDK's Streamable HTTP client over a fetch
 * shim that calls the handlers directly), the Mock provider, recorded GitHub fixtures (global `fetch` is stubbed with
 * `createFixtureFetch`), bundled demo runs and the in-memory store. No network, no server, no keys: the bearer token
 * and the configured key are built at runtime.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { type CallToolResult, LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type CreateProviderOptions,
  creditKeys,
  createVisitorId,
  getConfig,
  getRun,
  getStore,
  hashClientIp,
  type KeyValueStore,
  type LLMProvider,
  resetSandboxDetection,
  resetStoreForTests,
  resolveSigningSecret,
  SHARE_ID_PATTERN,
  SIMULATED_REPORT_LINE,
} from '@/core';
import notFoundJson from '@/core/github/__fixtures__/not-found.json';
import prJson from '@/core/github/__fixtures__/pr-1.json';
import repoJson from '@/core/github/__fixtures__/repo.json';
import { createFixtureFetch, type GitHubFixture } from '@/core/github/fixtures';
import { MCP_SERVER_NAME, MCP_TOOL_NAMES, McpRunReportSchema, type McpRunReport } from '@/mcp/server';

// Lets a test swap in its own provider (by default the real factory runs: AI_PROVIDER=mock) and records every saved
// run, so a cancelled review can be shown to save nothing.
const coreOverride = vi.hoisted(() => ({
  provider: null as null | (() => LLMProvider),
  saves: 0,
}));

vi.mock('@/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/core')>();
  return {
    ...actual,
    createProvider: (options: CreateProviderOptions = {}) =>
      coreOverride.provider ? coreOverride.provider() : actual.createProvider(options),
    saveRun: (...args: Parameters<typeof actual.saveRun>) => {
      coreOverride.saves += 1;
      return actual.saveRun(...args);
    },
  };
});

import { DELETE, dynamic, GET, maxDuration, POST, runtime } from './route';

const FIXTURES = [prJson, repoJson, notFoundJson] as GitHubFixture[];
const PR_URL = 'https://github.com/lawry98/codereview-ai/pull/1';
const DEMO_ID = 'demo-ts-sql-injection';
const ENDPOINT = 'https://mcp.example/api/mcp';
const MAX_BODY_BYTES = 64 * 1024;
const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;
/** A 40-character bearer token built at runtime (never a literal in the repo). */
const TOKEN = ['mcp', 'route', 'test', 'token', 'Hq4Zt8Lm2Vb6Nc0Xs'].join('-').padEnd(40, 'k');
/** A configured provider key that matches no key-shaped pattern, built at runtime. */
const PROVIDER_KEY = ['configured', 'provider', 'key', 'Wd5Fg7Jk9Lp3'].join('_');

let ipCounter = 0;

/** A fresh client IP per call site, so tests do not share credit counters unless they mean to. */
function nextIp(): string {
  ipCounter += 1;
  return `203.0.113.${ipCounter}`;
}

interface PostOptions {
  ip?: string;
  url?: string;
  headers?: Record<string, string>;
  raw?: string;
  signal?: AbortSignal;
}

function postRaw(body: string, { ip = nextIp(), url = ENDPOINT, headers = {}, signal }: PostOptions = {}) {
  return POST(
    new Request(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'x-forwarded-for': ip,
        ...headers,
      },
      body,
      signal,
    })
  );
}

let nextId = 0;

/** One JSON-RPC request; every non-initialize request carries the negotiated protocol version header. */
function rpc(method: string, params: Record<string, unknown>, options: PostOptions = {}): Promise<Response> {
  nextId += 1;
  const versionHeader: Record<string, string> =
    method === 'initialize' ? {} : { 'mcp-protocol-version': LATEST_PROTOCOL_VERSION };
  return postRaw(JSON.stringify({ jsonrpc: '2.0', id: nextId, method, params }), {
    ...options,
    headers: { ...versionHeader, ...options.headers },
  });
}

const INITIALIZE_PARAMS = {
  protocolVersion: LATEST_PROTOCOL_VERSION,
  capabilities: {},
  clientInfo: { name: 'route-test', version: '0.0.0' },
};

function callTool(name: string, args: Record<string, unknown>, options: PostOptions = {}): Promise<Response> {
  return rpc('tools/call', { name, arguments: args }, options);
}

interface JsonRpcReply {
  jsonrpc: '2.0';
  id?: number | string | null;
  method?: string;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

/** The JSON-RPC messages of an SSE reply (`data:` lines), after checking it is one. */
async function readSse(response: Response): Promise<JsonRpcReply[]> {
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toMatch(/^text\/event-stream/);
  const text = await response.text();
  return text
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => JSON.parse(line.slice('data:'.length)) as JsonRpcReply);
}

/** The one response (not a notification) in an SSE reply. */
async function resultOf(response: Response): Promise<Record<string, unknown>> {
  const replies = (await readSse(response)).filter((message) => message.id !== undefined);
  expect(replies).toHaveLength(1);
  expect(replies[0].error).toBeUndefined();
  return replies[0].result!;
}

async function toolResultOf(response: Response): Promise<CallToolResult> {
  return (await resultOf(response)) as CallToolResult;
}

function reportOf(result: CallToolResult): McpRunReport {
  return McpRunReportSchema.parse(result.structuredContent);
}

function textOf(result: CallToolResult): string {
  const [item] = result.content;
  if (item?.type !== 'text') throw new Error('expected a text item');
  return item.text;
}

/** The process store the route uses (memory: no Upstash env here). */
function routeStore(): KeyValueStore {
  return getStore(getConfig());
}

/** Today's per-IP and global demo-credit counters for `ip` (null when never incremented). */
async function creditCounters(ip: string): Promise<{ ip: number | null; global: number | null }> {
  const { secret } = resolveSigningSecret(getConfig());
  const keys = creditKeys({ visitorId: createVisitorId(), ipHash: await hashClientIp(ip, secret) });
  const store = routeStore();
  return { ip: await store.get<number>(keys.ip), global: await store.get<number>(keys.global) };
}

/** Sets today's per-IP counter for `ip` to `count`. */
async function setIpCounter(ip: string, count: number): Promise<void> {
  const { secret } = resolveSigningSecret(getConfig());
  const keys = creditKeys({ visitorId: createVisitorId(), ipHash: await hashClientIp(ip, secret) });
  await routeStore().set(keys.ip, count);
}

/** Every response header as `name: value` lines. */
function headerDump(response: Response): string {
  return [...response.headers].map(([name, value]) => `${name}: ${value}`).join('\n');
}

/** Everything any console method was called with, as one string. */
function consoleDump(): string {
  return JSON.stringify(CONSOLE_METHODS.map((method) => vi.mocked(console[method]).mock.calls));
}

let fixtureFetch: ReturnType<typeof vi.fn<typeof fetch>>;

beforeEach(() => {
  // Zero-secret baseline: Mock provider, in-memory store, default limits, open mode, GitHub over recorded fixtures.
  vi.stubEnv('AI_PROVIDER', 'mock');
  vi.stubEnv('ANTHROPIC_API_KEY', '');
  vi.stubEnv('OPENAI_API_KEY', '');
  vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '');
  vi.stubEnv('RATE_LIMIT_PER_DAY', '');
  vi.stubEnv('DEMO_DAILY_LIMIT', '');
  vi.stubEnv('DEMO_SIGNING_SECRET', '');
  vi.stubEnv('SHARE_TTL_DAYS', '');
  vi.stubEnv('GITHUB_TOKEN', '');
  vi.stubEnv('MCP_AUTH_TOKEN', '');
  vi.stubEnv('PUBLIC_BASE_URL', '');
  vi.stubEnv('SANDBOX_PROVIDER', 'off');
  resetStoreForTests();
  resetSandboxDetection();
  coreOverride.provider = null;
  coreOverride.saves = 0;
  fixtureFetch = vi.fn<typeof fetch>(createFixtureFetch(FIXTURES));
  vi.stubGlobal('fetch', fixtureFetch);
  for (const method of CONSOLE_METHODS) vi.spyOn(console, method).mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('route segment config', () => {
  it('runs on Node.js, is never cached and allows 300 s like /api/review', () => {
    expect(runtime).toBe('nodejs');
    expect(dynamic).toBe('force-dynamic');
    expect(maxDuration).toBe(300);
  });
});

describe('stateless MCP exchange (open mode)', () => {
  it('answers initialize and then tools/list in separate POSTs, with no session id', async () => {
    const init = await rpc('initialize', INITIALIZE_PARAMS);
    expect(init.headers.get('mcp-session-id')).toBeNull();
    expect(init.headers.get('connection')).toBeNull();
    const initResult = await resultOf(init);
    expect(initResult.protocolVersion).toBe(LATEST_PROTOCOL_VERSION);
    expect(initResult.serverInfo).toMatchObject({ name: MCP_SERVER_NAME });

    const initialized = await postRaw(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }), {
      headers: { 'mcp-protocol-version': LATEST_PROTOCOL_VERSION },
    });
    expect(initialized.status).toBe(202);

    const list = await resultOf(await rpc('tools/list', {}));
    expect((list.tools as { name: string }[]).map((tool) => tool.name)).toEqual([...MCP_TOOL_NAMES]);
    expect(fixtureFetch).not.toHaveBeenCalled();
  });

  it('serves get_run for a bundled demo run without network or credits, linked from the request origin', async () => {
    const ip = nextIp();
    const result = await toolResultOf(await callTool('get_run', { id: DEMO_ID }, { ip }));

    expect(result.isError).toBeUndefined();
    const report = reportOf(result);
    expect(report.shareId).toBe(DEMO_ID);
    expect(report.shareUrl).toBe(`https://mcp.example/r/${DEMO_ID}`);
    expect(fixtureFetch).not.toHaveBeenCalled();
    expect(await creditCounters(ip)).toEqual({ ip: null, global: null });
  });

  it('builds share links under PUBLIC_BASE_URL when it is set', async () => {
    vi.stubEnv('PUBLIC_BASE_URL', 'https://reviews.example/base/');
    const report = reportOf(await toolResultOf(await callTool('get_run', { id: DEMO_ID })));
    expect(report.shareUrl).toBe(`https://reviews.example/base/r/${DEMO_ID}`);
  });

  it('reviews a PR with the Mock: simulated report, share link from the origin, one demo credit', async () => {
    const ip = nextIp();
    const result = await toolResultOf(
      await callTool('review_pr', { url: PR_URL }, { ip, url: 'http://review.test:3000/api/mcp' })
    );

    expect(result.isError).toBeUndefined();
    const report = reportOf(result);
    expect(report.status).toBe('done');
    expect(report.simulated).toBe(true);
    expect(report.provider).toBe('mock');
    expect(report.findings.length).toBeGreaterThan(0);
    expect(textOf(result)).toContain(SIMULATED_REPORT_LINE);
    expect(report.shareId).toMatch(SHARE_ID_PATTERN);
    expect(report.shareUrl).toBe(`http://review.test:3000/r/${report.shareId}`);
    expect(await getRun(report.shareId!, { store: routeStore() })).not.toBeNull();
    expect(fixtureFetch).toHaveBeenCalled();
    expect(await creditCounters(ip)).toEqual({ ip: 1, global: 1 });
  });

  it('refuses a review with the credits message once the IP cap is reached, before any fetch or run', async () => {
    vi.stubEnv('RATE_LIMIT_PER_DAY', '1');
    const ip = nextIp();
    await setIpCounter(ip, 3);

    const result = await toolResultOf(await callTool('review_pr', { url: PR_URL }, { ip }));

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain(
      'Free demo runs are used up: you have reached the daily limit of 3 free live runs for your network (ip limit).'
    );
    // MCP takes no API key, so the refusal names what works here instead of the web's BYOK hint.
    expect(textOf(result)).toContain('This MCP endpoint takes no API key: try again after the reset');
    expect(textOf(result)).toContain('MCP_AUTH_TOKEN');
    expect(textOf(result)).not.toContain('Add your own');
    expect(result.structuredContent).toBeUndefined();
    expect(fixtureFetch).not.toHaveBeenCalled();
    expect(coreOverride.saves).toBe(0);
    // A different network still has credits.
    const other = await toolResultOf(await callTool('review_pr', { url: PR_URL }));
    expect(other.isError).toBeUndefined();
  });

  it('returns tool input errors as isError results without spending a credit', async () => {
    const ip = nextIp();
    const result = await toolResultOf(await callTool('review_pr', { url: 'https://example.com/x' }, { ip }));
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('GitHub');
    expect(await creditCounters(ip)).toEqual({ ip: null, global: null });
  });

  it.each(['the request aborts', 'the reader cancels the stream'])(
    'closes the server when %s: the run is aborted and not saved',
    async (how) => {
      let chatSignal: AbortSignal | undefined;
      coreOverride.provider = () => ({
        id: 'anthropic',
        model: 'test-model',
        simulated: false,
        chat: (_request, options) =>
          new Promise((_resolve, reject) => {
            chatSignal = options?.signal;
            chatSignal?.addEventListener('abort', () => reject(chatSignal?.reason), { once: true });
          }),
        stream: async function* () {
          throw new Error('not used');
        },
      });
      const controller = new AbortController();
      const response = await callTool('review_pr', { url: PR_URL }, { signal: controller.signal });
      expect(response.status).toBe(200);

      await vi.waitFor(() => expect(chatSignal).toBeDefined());
      if (how === 'the request aborts') {
        controller.abort();
        await vi.waitFor(() => expect(chatSignal?.aborted).toBe(true));
        // The stream ends without a result.
        const replies = await readSse(response);
        expect(replies.filter((message) => message.id !== undefined)).toEqual([]);
      } else {
        await response.body!.cancel();
        await vi.waitFor(() => expect(chatSignal?.aborted).toBe(true));
      }
      // Let the aborted run settle: nothing is saved.
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(coreOverride.saves).toBe(0);
    }
  );

  it('works with the SDK Streamable HTTP client over a fetch shim', async () => {
    const shim = async (url: string | URL, init?: RequestInit): Promise<Response> => {
      const request = new Request(url, init);
      if (request.method === 'POST') return POST(request);
      if (request.method === 'GET') return GET();
      if (request.method === 'DELETE') return DELETE();
      throw new Error(`unexpected ${request.method}`);
    };
    const client = new Client({ name: 'route-test-client', version: '0.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(ENDPOINT), { fetch: shim }));
    try {
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual([...MCP_TOOL_NAMES]);
      const result = (await client.callTool({ name: 'get_run', arguments: { id: DEMO_ID } })) as CallToolResult;
      expect(reportOf(result).shareUrl).toBe(`https://mcp.example/r/${DEMO_ID}`);
    } finally {
      await client.close();
    }
  });
});

describe('MCP_AUTH_TOKEN', () => {
  it('requires the bearer token, compares it exactly and uses no credits', async () => {
    vi.stubEnv('MCP_AUTH_TOKEN', TOKEN);
    vi.stubEnv('ANTHROPIC_API_KEY', PROVIDER_KEY);
    const responses: Response[] = [];
    const texts: string[] = [];
    const record = async (response: Response) => {
      responses.push(response);
      const text = await response.clone().text();
      texts.push(text);
      return response;
    };

    const wrongToken = `${TOKEN.slice(0, -1)}x`;
    for (const authorization of [null, `Bearer ${wrongToken}`, `Basic ${TOKEN}`, TOKEN, `Bearer ${TOKEN} extra`]) {
      const response = await record(
        await rpc('initialize', INITIALIZE_PARAMS, { headers: authorization ? { authorization } : {} })
      );
      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toBe('Bearer');
      expect(await response.json()).toEqual({ error: 'Unauthorized.' });
    }

    const authorization = `Bearer ${TOKEN}`;
    const init = await record(await rpc('initialize', INITIALIZE_PARAMS, { headers: { authorization } }));
    expect((await resultOf(init)).serverInfo).toMatchObject({ name: MCP_SERVER_NAME });
    // Scheme case-insensitive, like any HTTP auth scheme.
    const list = await record(await rpc('tools/list', {}, { headers: { authorization: `bearer ${TOKEN}` } }));
    expect(list.status).toBe(200);

    // Even with this network's demo credits used up, a token-authenticated review runs and spends none.
    vi.stubEnv('RATE_LIMIT_PER_DAY', '1');
    const ip = nextIp();
    await setIpCounter(ip, 3);
    const review = await record(await callTool('review_pr', { url: PR_URL }, { ip, headers: { authorization } }));
    const result = await toolResultOf(review);
    expect(result.isError).toBeUndefined();
    expect(reportOf(result).simulated).toBe(true);
    expect(await creditCounters(ip)).toEqual({ ip: 3, global: null });

    for (const [index, response] of responses.entries()) {
      for (const secret of [TOKEN, PROVIDER_KEY]) {
        expect(texts[index]).not.toContain(secret);
        expect(headerDump(response)).not.toContain(secret);
      }
    }
    expect(consoleDump()).not.toContain(TOKEN);
    expect(consoleDump()).not.toContain(PROVIDER_KEY);
  });

  it('hands the transport neither the bearer token nor cookies', async () => {
    vi.stubEnv('MCP_AUTH_TOKEN', TOKEN);
    const handleRequest = vi.spyOn(WebStandardStreamableHTTPServerTransport.prototype, 'handleRequest');
    const cookie = 'cr_vid=visitor-cookie-value; other=1';

    const response = await rpc('initialize', INITIALIZE_PARAMS, {
      headers: { authorization: `Bearer ${TOKEN}`, cookie },
    });

    expect((await resultOf(response)).serverInfo).toMatchObject({ name: MCP_SERVER_NAME });
    expect(handleRequest).toHaveBeenCalledTimes(1);
    const [forwarded] = handleRequest.mock.calls[0];
    expect(forwarded.headers.get('authorization')).toBeNull();
    expect(forwarded.headers.get('cookie')).toBeNull();
    expect(forwarded.headers.get('accept')).toBe('application/json, text/event-stream');
    expect(forwarded.method).toBe('POST');
  });

  it('answers 503 with a fixed text for a token shorter than 32 characters, even with that token', async () => {
    const shortToken = TOKEN.slice(0, 20);
    vi.stubEnv('MCP_AUTH_TOKEN', shortToken);

    const response = await rpc('initialize', INITIALIZE_PARAMS, { headers: { authorization: `Bearer ${shortToken}` } });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'The MCP endpoint is misconfigured.' });
    expect(consoleDump()).toContain('MCP_AUTH_TOKEN');
    expect(consoleDump()).not.toContain(shortToken);
  });

  it('checks the token before reading the body', async () => {
    vi.stubEnv('MCP_AUTH_TOKEN', TOKEN);
    const response = await postRaw('x'.repeat(MAX_BODY_BYTES + 1));
    expect(response.status).toBe(401);
  });
});

describe('public repositories only', () => {
  const PULL_PATH = '/repos/lawry98/codereview-ai/pulls/1';
  const REPO_PATH = '/repos/lawry98/codereview-ai';

  /** GitHub where the repository exists for the server's token as `change` says. */
  function serveRepository(change: { status?: number; repository?: object }) {
    const fixtures = structuredClone(FIXTURES);
    for (const { entries } of fixtures) {
      for (const entry of entries) {
        if (entry.path !== PULL_PATH && entry.path !== REPO_PATH) continue;
        if (change.status) Object.assign(entry, { status: change.status, body: { message: 'No' } });
        const body = entry.body as { base?: { repo?: object } };
        Object.assign(body.base?.repo ?? body, change.repository);
      }
    }
    fixtureFetch = vi.fn<typeof fetch>(createFixtureFetch(fixtures));
    vi.stubGlobal('fetch', fixtureFetch);
  }

  it.each([
    ['without a token', {}],
    ['behind the bearer token', { authorization: `Bearer ${TOKEN}` }],
  ])('refuses a private repository like a missing one, %s', async (_name, headers: Record<string, string>) => {
    if (headers.authorization) vi.stubEnv('MCP_AUTH_TOKEN', TOKEN);
    vi.stubEnv('GITHUB_TOKEN', ['ghp', 'mcp', 'route', 'reader', 'token', 'Vb6Nc0Xs5Hq4'].join('_'));
    for (const [tool, url] of [
      ['review_pr', PR_URL],
      ['review_repo', 'https://github.com/lawry98/codereview-ai'],
    ]) {
      const answers: string[] = [];
      for (const change of [
        { status: 404 },
        { repository: { private: true, visibility: 'private' } },
        { repository: { private: true, visibility: 'internal' } },
        { status: 403 },
      ]) {
        serveRepository(change);
        const result = await toolResultOf(await callTool(tool, { url }, { headers }));
        expect(result.isError).toBe(true);
        expect(fixtureFetch).toHaveBeenCalledTimes(1);
        const report = reportOf(result);
        expect(report.error?.code).toBe('source_not_found');
        const stored = await getRun(report.shareId!, { store: routeStore() });
        expect(stored).not.toHaveProperty('source');
        const same = { ...report, runId: '', shareId: '', shareUrl: '', durationMs: 0 };
        answers.push(JSON.stringify([same, textOf(result).replaceAll(report.shareId!, '<id>')]));
      }
      expect(new Set(answers).size).toBe(1);
    }
  });

  it('saves the diff of a public pull request with the run', async () => {
    const report = reportOf(await toolResultOf(await callTool('review_pr', { url: PR_URL })));
    const stored = await getRun(report.shareId!, { store: routeStore() });
    expect(stored?.source?.files).toHaveLength(3);
  });
});

describe('request limits and methods', () => {
  it('rejects a body over 64 KiB with 413 (declared or streamed)', async () => {
    const padding = 'x'.repeat(MAX_BODY_BYTES);
    const params = { ...INITIALIZE_PARAMS, padding };
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params });
    const response = await postRaw(body);
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: 'Request body is too large' });

    const declared = await postRaw('{}', { headers: { 'content-length': String(MAX_BODY_BYTES + 1) } });
    expect(declared.status).toBe(413);
  });

  it('rejects a non-JSON content type with 415, malformed JSON and batches with 400', async () => {
    const wrongType = await postRaw(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), {
      headers: { 'content-type': 'text/plain' },
    });
    expect(wrongType.status).toBe(415);

    expect((await postRaw('{"jsonrpc":')).status).toBe(400);
    const batch = await postRaw(JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'tools/list' }]));
    expect(batch.status).toBe(400);
  });

  it('leaves the transport to refuse a client that does not accept SSE (406)', async () => {
    const response = await rpc('initialize', INITIALIZE_PARAMS, { headers: { accept: 'application/json' } });
    expect(response.status).toBe(406);
  });

  it('answers 500 with a generic message on invalid configuration', async () => {
    vi.stubEnv('AI_PROVIDER', 'anthropic');
    const response = await rpc('initialize', INITIALIZE_PARAMS);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Service configuration error. Please contact support.' });
  });

  it('answers GET and DELETE with 405 (no session stream, no session to end)', async () => {
    for (const response of [GET(), DELETE()]) {
      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe('POST');
      expect(await response.json()).toEqual({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Method not allowed.' },
        id: null,
      });
    }
  });
});
