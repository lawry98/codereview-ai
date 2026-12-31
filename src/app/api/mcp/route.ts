import { createHash, timingSafeEqual } from 'node:crypto';

import {
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';

import {
  type CoreConfig,
  creditLimitsFromConfig,
  getConfig,
  getStore,
  type KeyValueStore,
  resolveSandbox,
} from '@/core';
import {
  creditsExhaustedMessage,
  guardRunAccess,
  jsonError,
  readJsonBody,
  setupErrorResponse,
} from '@/lib/run-guard';
import type { CreditsErrorBody } from '@/lib/run-protocol';
import { type BeforeReviewResult, createCodeReviewMcpServer } from '@/mcp/server';

// The MCP SDK, Octokit and the provider SDKs need the Node.js runtime; every request is its own stateless MCP exchange.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// Same budget as /api/review: a `review_pr`/`review_repo` call runs the same engine under the same 240 s agent limit.
export const maxDuration = 300;

/**
 * One JSON-RPC message (batches are refused: `readJsonBody` wants an object). A `tools/call` carries at most a GitHub
 * URL (<= 500 chars) and a mode; `initialize` carries client info and capabilities, so 64 KiB is generous.
 */
const MCP_MAX_BODY_BYTES = 64 * 1024;

/** The 503 text when `MCP_AUTH_TOKEN` is set but too short (P5-plan-13: fail closed, never silently open). */
const MISCONFIGURED_MESSAGE = 'The MCP endpoint is misconfigured.';
/** The 401 text: the same for a missing, malformed or wrong bearer token. */
const UNAUTHORIZED_MESSAGE = 'Unauthorized.';
/**
 * The end of the tool error for a reached demo cap. The web text offers BYOK, which MCP does not take, so this names
 * what works over MCP instead (P5-BV4-02).
 */
const MCP_CREDITS_ADVICE =
  'This MCP endpoint takes no API key: try again after the reset, replay a recorded run with get_run, or run the ' +
  'local stdio MCP server on your own key. A self-hosted endpoint can set MCP_AUTH_TOKEN to serve token holders ' +
  'without demo limits.';

/**
 * POST /api/mcp
 * Stateless Streamable HTTP for remote MCP clients (P5-plan-12, -13): the tools of `src/mcp/server.ts` behind the
 * SDK's Web-standard transport, a new server and transport per request, SSE replies so progress notifications keep a
 * long review alive. Before any MCP processing, in order: configuration (ConfigError -> 500 generic; a set but short
 * `MCP_AUTH_TOKEN` -> 503) -> bearer token when `MCP_AUTH_TOKEN` is set (constant-time compare, else 401 with
 * `WWW-Authenticate: Bearer` and no detail) -> JSON body of at most 64 KiB (413/415/400). With a token, review calls
 * use no demo credits; without one, each `review_pr`/`review_repo` call consumes one demo credit through
 * `guardRunAccess` (MCP clients keep no cookie, so the per-IP and global caps are what bind) and a reached cap is a
 * tool error with the credits message. `tools/list` and `get_run` are free. No BYOK over MCP. Only public repositories
 * are reviewed, in both modes. All review logic lives in `src/core/`; the tools live in `src/mcp/server.ts`.
 */
export async function POST(request: Request): Promise<Response> {
  try {
    // Reads env once (throws ConfigError on invalid configuration); never returned or logged.
    const config = getConfig();
    const denied = checkAuthorization(request, config);
    if (denied) return denied;

    const read = await readJsonBody(request, MCP_MAX_BODY_BYTES);
    if (!read.ok) return read.response;

    const store = getStore(config);
    return await handleMcpMessage(request, read.body, config, store);
  } catch (error) {
    return setupErrorResponse(error, 'MCP endpoint');
  }
}

/** Stateless transport: there is no session stream to open (GET) or session to end (DELETE). */
export function GET(): Response {
  return methodNotAllowed();
}

export function DELETE(): Response {
  return methodNotAllowed();
}

function methodNotAllowed(): Response {
  return Response.json(
    { jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null },
    { status: 405, headers: { Allow: 'POST' } }
  );
}

/**
 * 503 when the token configuration is invalid, 401 when a token is configured and the request does not carry it as
 * `Authorization: Bearer <token>`, else null (open mode, or the right token). Never logs or echoes a header value.
 */
function checkAuthorization(request: Request, config: Pick<CoreConfig, 'mcp'>): Response | null {
  if (config.mcp.authTokenInvalid) {
    // Names the variable and the rule only; the invalid value is never stored in the config.
    console.error('MCP endpoint refused: MCP_AUTH_TOKEN is set but shorter than 32 characters.');
    return jsonError(MISCONFIGURED_MESSAGE, 503);
  }
  const expected = config.mcp.authToken;
  if (expected === null) return null;
  if (bearerMatches(request.headers.get('authorization'), expected)) return null;
  return jsonError(UNAUTHORIZED_MESSAGE, 401, { headers: { 'WWW-Authenticate': 'Bearer' } });
}

/**
 * True when `header` is `Bearer <expected>` (scheme case-insensitive). Both sides are hashed to SHA-256 first, so
 * `timingSafeEqual` compares equal-length digests and the time taken reveals neither the token nor its length.
 */
function bearerMatches(header: string | null, expected: string): boolean {
  // The configured token is trimmed, so the presented one is too. A missing or non-Bearer header compares as ''.
  const provided = /^Bearer[ \t]+(.*)$/i.exec(header ?? '')?.[1]?.trim() ?? '';
  const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest();
  // Always compare (also for a missing header) so every refusal takes the same path; `expected` is never empty.
  return timingSafeEqual(digest(provided), digest(expected));
}

/**
 * Runs one JSON-RPC message through a fresh server and stateless transport. Both are closed when the reply ends:
 * at once for a plain JSON or 202 reply, else when the SSE stream finishes, the client cancels it or the request
 * aborts (closing the transport aborts a running tool call, which is then not saved).
 */
async function handleMcpMessage(
  request: Request,
  body: Record<string, unknown>,
  config: CoreConfig,
  store: KeyValueStore
): Promise<Response> {
  const server = createCodeReviewMcpServer({
    config,
    store,
    beforeReview: creditHook(request, config, store),
    resolveSandbox: async () => {
      const availability = await resolveSandbox(config);
      return availability.available ? availability.provider : null;
    },
    shareBaseUrl: config.publicBaseUrl ?? new URL(request.url).origin,
    // Also behind a bearer token: it lets a client in, not at whatever this server's GitHub token can read.
    publicOnly: true,
  });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined });

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    void server.close().catch(() => undefined);
  };

  try {
    await server.connect(transport);
    // The tools never see the bearer token or cookies: the transport gets the method, URL and the other headers only
    // (the body is already parsed, so the copy needs none).
    const headers = new Headers(request.headers);
    headers.delete('authorization');
    headers.delete('cookie');
    const response = await transport.handleRequest(new Request(request.url, { method: 'POST', headers }), {
      parsedBody: body,
    });
    return closeWhenDone(response, close, request.signal);
  } catch (error) {
    close();
    throw error;
  }
}

/**
 * The demo-credit check of one review call. Token mode: always allowed, no credits. Open mode: one credit per call
 * (`guardRunAccess` without BYOK); a reached cap becomes a tool error naming the cap and its reset like the 429 body's
 * `error` text, but ending with the MCP advice (no BYOK here).
 * The credit headers and any new visitor cookie are dropped: the reply is already streaming when a tool call runs,
 * and MCP clients keep no cookie.
 */
function creditHook(
  request: Request,
  config: CoreConfig,
  store: KeyValueStore
): () => Promise<BeforeReviewResult> {
  if (config.mcp.authToken !== null) return async () => ({ ok: true });
  return async () => {
    const access = await guardRunAccess(request, { config, store, byok: null });
    if (access.ok) return { ok: true };
    const refusal = (await access.response.json()) as CreditsErrorBody;
    const limits = creditLimitsFromConfig(config);
    return { ok: false, message: creditsExhaustedMessage(refusal.scope, limits, refusal.resetAt, MCP_CREDITS_ADVICE) };
  };
}

/**
 * The transport's reply with `close` hooked to its end. A non-SSE reply (JSON-RPC error, 202 for notifications) is
 * complete already, so `close` runs at once. An SSE body is passed through chunk by chunk and `close` runs when it
 * ends, when the reader cancels it or when `signal` aborts (closing the transport ends the stream). The `Connection`
 * header is dropped, as for the run streams: the runtime frames the response itself.
 */
function closeWhenDone(response: Response, close: () => void, signal: AbortSignal): Response {
  const source = response.body;
  const isStream = (response.headers.get('content-type') ?? '').toLowerCase().startsWith('text/event-stream');
  if (!source || !isStream) {
    close();
    return response;
  }

  const finish = () => {
    signal.removeEventListener('abort', finish);
    close();
  };
  if (signal.aborted) finish();
  else signal.addEventListener('abort', finish, { once: true });

  const reader = source.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          finish();
          controller.close();
          return;
        }
        controller.enqueue(value);
      } catch (error) {
        finish();
        controller.error(error);
      }
    },
    async cancel(reason) {
      finish();
      await reader.cancel(reason).catch(() => undefined);
    },
  });

  const headers = new Headers(response.headers);
  headers.delete('connection');
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}
