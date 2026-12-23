import { NextRequest, NextResponse } from 'next/server';
import {
  checkRateLimit,
  ConfigError,
  createProvider,
  getClientIdentifier,
  getConfig,
  getStore,
  InputError,
  parseGitHubUrl,
  recordUsage,
  reviewTarget,
  ReviewTargetInputSchema,
  toErrorInfo,
} from '@/core';
import { sseResponse } from '@/lib/sse';

// Octokit, the provider SDKs and long-lived streams need the Node.js runtime; runs are per request, never cached.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// Deliberately above the agent's 240 s wall-time limit (DEFAULT_AGENT_LIMITS.maxWallTimeMs), leaving room for the
// GitHub fetches before the first step and the final events. On Vercel this needs Fluid compute (the default).
export const maxDuration = 300;

/** The body is `{ url }` (a GitHub URL is at most 2 KiB), so anything above 8 KiB is rejected before parsing. */
const MAX_BODY_BYTES = 8 * 1024;

function errorResponse(error: string, status: number, extra: Record<string, unknown> = {}): NextResponse {
  return NextResponse.json({ error, ...extra }, { status });
}

/**
 * POST /api/review
 * Thin HTTP adapter over core `reviewTarget`: validate `{ url }` -> config -> rate limit -> provider, answering
 * 400/413/429/500 JSON before any streaming; then a 200 `text/event-stream` of the run's `RunEvent`s that ends after
 * its terminal `done` or `error` event. All review logic (GitHub source, agent loop, events) lives in `src/core/`.
 */
export async function POST(request: NextRequest) {
  let setup: Awaited<ReturnType<typeof prepareRun>>;
  try {
    setup = await prepareRun(request);
  } catch (error) {
    return mapSetupError(error);
  }
  if (!setup.ok) return setup.response;

  const { input, config, store, clientId, provider } = setup;
  return sseResponse(
    async (send, signal) => {
      try {
        // Errors are reported to the client as the run's `error` event before reviewTarget rethrows them.
        await reviewTarget(input, { provider, config, emit: send, signal });
      } catch (error) {
        if (signal.aborted) console.info('Review run cancelled: the client disconnected.');
        else console.error('Review run failed:', toErrorInfo(error).code);
        return;
      }

      // The `done` event has been sent: count the review against the daily limit (only completed runs count).
      try {
        await recordUsage(store, clientId);
      } catch (error) {
        console.error('Failed to record rate-limit usage:', errorName(error));
      }
    },
    { signal: request.signal }
  );
}

/** Everything that can fail with a plain JSON reply, in order: body, URL, configuration, rate limit, provider. */
async function prepareRun(request: NextRequest) {
  const read = await readJsonBody(request);
  if (!read.ok) return read;

  const parsed = ReviewTargetInputSchema.safeParse(read.body);
  if (!parsed.success) {
    return { ok: false as const, response: errorResponse(parsed.error.issues[0]?.message ?? 'Invalid request', 400) };
  }
  // Rejects non-GitHub and malformed URLs with an InputError (-> 400) before anything streams.
  parseGitHubUrl(parsed.data.url);

  // Reads env once (throws ConfigError on invalid configuration); never returned or logged.
  const config = getConfig();
  const store = getStore(config);

  const clientId = getClientIdentifier(request.headers);
  const rateLimit = await checkRateLimit(store, clientId, { limit: config.rateLimitPerDay });
  if (!rateLimit.allowed) {
    return {
      ok: false as const,
      response: errorResponse(
        `Daily limit reached (${rateLimit.limit} reviews per day). Please try again tomorrow.`,
        429,
        { limit: rateLimit.limit, remaining: 0 }
      ),
    };
  }

  const provider = createProvider({ config });
  return { ok: true as const, input: parsed.data, config, store, clientId, provider };
}

/** Reads and parses the JSON body, returning a 400/413 response for oversized, malformed or non-object bodies. */
async function readJsonBody(
  request: NextRequest
): Promise<{ ok: true; body: object } | { ok: false; response: NextResponse }> {
  const tooLarge = () => ({ ok: false as const, response: errorResponse('Request body is too large', 413) });

  const declaredLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) return tooLarge();

  const raw = await readBodyText(request, MAX_BODY_BYTES);
  if (raw === null) return tooLarge();

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return { ok: false, response: errorResponse('Request body must be valid JSON', 400) };
  }

  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, response: errorResponse('Request body must be a JSON object', 400) };
  }
  return { ok: true, body };
}

/**
 * Reads the body as UTF-8 text, stopping as soon as it exceeds `maxBytes` (returns `null`), so a chunked upload with
 * no or a false `content-length` is never buffered whole.
 */
async function readBodyText(request: NextRequest, maxBytes: number): Promise<string | null> {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/** Maps errors thrown before streaming onto the HTTP contract. Messages are fixed strings or core input messages. */
function mapSetupError(error: unknown): NextResponse {
  if (error instanceof ConfigError) {
    // ConfigError messages name variables, never their values.
    console.error('Configuration error:', error.message);
    return errorResponse('Service configuration error. Please contact support.', 500);
  }
  if (error instanceof InputError) {
    return errorResponse(error.message, 400);
  }
  console.error('Unexpected error in review endpoint:', errorName(error));
  return errorResponse('An unexpected error occurred. Please try again.', 500);
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'non-Error value thrown';
}
