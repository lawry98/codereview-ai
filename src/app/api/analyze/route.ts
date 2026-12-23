import { NextRequest, NextResponse } from 'next/server';
import {
  checkRateLimit,
  ConfigError,
  createProvider,
  getClientIdentifier,
  getConfig,
  getStore,
  InputError,
  OutputValidationError,
  ProviderError,
  recordUsage,
  reviewCode,
  ReviewInputSchema,
} from '@/core';
import type { AnalyzeResponse } from '@/types';

// Reviews with extended thinking can take a while; give the function room to finish.
export const maxDuration = 60;

/**
 * Upper bound on the raw request body. A maximal snippet (`MAX_CODE_LENGTH` chars) is at most ~60 KB as JSON even
 * when every character is `\uXXXX`-escaped, so this only rejects requests that could never pass validation, before
 * they are parsed.
 */
const MAX_BODY_BYTES = 128 * 1024;

function errorResponse(error: string, status: number, extra: Record<string, unknown> = {}): NextResponse {
  return NextResponse.json({ error, ...extra }, { status });
}

/**
 * POST /api/analyze
 * Thin HTTP adapter over the core review engine: validate -> rate limit -> provider -> `reviewCode` -> JSON.
 * All review logic (prompting, structured output, validation) lives in `src/core/`.
 */
export async function POST(request: NextRequest) {
  try {
    const read = await readJsonBody(request);
    if (!read.ok) return read.response;

    const parsed = ReviewInputSchema.safeParse(read.body);
    if (!parsed.success) {
      return errorResponse(parsed.error.issues[0]?.message ?? 'Invalid request', 400);
    }

    // Reads env once (throws ConfigError on invalid configuration); never returned or logged.
    const config = getConfig();
    const store = getStore(config);

    const clientId = getClientIdentifier(request.headers);
    const rateLimit = await checkRateLimit(store, clientId, { limit: config.rateLimitPerDay });

    if (!rateLimit.allowed) {
      return errorResponse(
        `Daily limit reached (${rateLimit.limit} reviews per day). Please try again tomorrow.`,
        429,
        { limit: rateLimit.limit, remaining: 0 }
      );
    }

    const provider = createProvider({ config });
    const outcome = await reviewCode(parsed.data, { provider, signal: request.signal });

    // Only count successful reviews against the daily limit.
    try {
      await recordUsage(store, clientId);
    } catch (error) {
      // The review already succeeded (and was paid for); a store hiccup should not throw the result away.
      console.error('Failed to record rate-limit usage:', errorName(error));
    }

    const response: AnalyzeResponse = {
      ...outcome.result,
      simulated: outcome.simulated,
      provider: outcome.provider,
      model: outcome.model,
      rateLimit: {
        remaining: rateLimit.remaining,
        limit: rateLimit.limit,
      },
    };
    return NextResponse.json(response, { status: 200 });
  } catch (error) {
    return mapError(error);
  }
}

/** Reads and parses the JSON body, returning a 400/413 response for oversized, malformed or non-object bodies. */
async function readJsonBody(
  request: NextRequest
): Promise<{ ok: true; body: object } | { ok: false; response: NextResponse }> {
  const tooLarge = () => ({ ok: false as const, response: errorResponse('Request body is too large', 413) });

  const declaredLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) return tooLarge();

  const raw = await request.text();
  // `raw.length` counts UTF-16 units, which is never more than the UTF-8 byte count.
  if (raw.length > MAX_BODY_BYTES) return tooLarge();

  let body: unknown;
  try {
    // The client's HTTP request body (not model output; that is parsed only in core's structured-output helper).
    body = JSON.parse(raw);
  } catch {
    return { ok: false, response: errorResponse('Request body must be valid JSON', 400) };
  }

  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, response: errorResponse('Request body must be a JSON object', 400) };
  }
  return { ok: true, body };
}

/** Maps engine errors onto the endpoint's HTTP contract. Messages are fixed strings: nothing from env or SDKs leaks. */
function mapError(error: unknown): NextResponse {
  if (error instanceof ConfigError) {
    // ConfigError messages name variables, never their values.
    console.error('Configuration error:', error.message);
    return errorResponse('Service configuration error. Please contact support.', 500);
  }

  if (error instanceof InputError) {
    return errorResponse(error.message, 400);
  }

  if (error instanceof ProviderError) {
    console.error(`AI provider error (${error.kind}${error.status ? `, HTTP ${error.status}` : ''})`);
    switch (error.kind) {
      case 'rate_limit':
      case 'overloaded':
        return errorResponse('AI service is currently busy. Please try again in a moment.', 503);
      case 'auth':
        return errorResponse('API authentication failed. Please contact support.', 500);
      case 'refusal':
        return errorResponse('The AI service declined to review this code.', 500);
      default:
        return errorResponse('Failed to analyze code. Please try again.', 500);
    }
  }

  if (error instanceof OutputValidationError) {
    console.error(`AI output failed validation after ${error.attempts} attempt(s):`, error.issues.slice(0, 5));
    return errorResponse('Received invalid response from AI. Please try again.', 500);
  }

  console.error('Unexpected error in analyze endpoint:', errorName(error));
  return errorResponse('An unexpected error occurred. Please try again.', 500);
}

function errorName(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : 'non-Error value thrown';
}
