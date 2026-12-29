import type { NextRequest } from 'next/server';
import {
  createProvider,
  getConfig,
  getStore,
  OutputValidationError,
  ProviderError,
  redactSecrets,
  reviewCode,
  ReviewInputSchema,
} from '@/core';
import { guardRunAccess, jsonError, readJsonBody, setupErrorResponse, splitByok } from '@/lib/run-guard';
import type { AnalyzeResponse } from '@/types';

// Reviews with extended thinking can take a while; give the function room to finish.
export const maxDuration = 60;

/**
 * Upper bound on the raw request body in UTF-8 bytes. A maximal snippet (`MAX_CODE_LENGTH` chars) is at most ~60 KB
 * as JSON even when every character is `\uXXXX`-escaped, and a `byok` key is at most 512 chars, so this only rejects
 * requests that could never pass validation, before they are parsed.
 */
const MAX_BODY_BYTES = 128 * 1024;

/**
 * POST /api/analyze
 * Thin HTTP adapter over the core review engine. In order: JSON body (415/413/400) -> BYOK split (400) -> snippet
 * validation (400) -> config -> store -> provider (the visitor's own key for BYOK) -> demo credit (429; BYOK skips it,
 * consumed at start and never refunded) -> `reviewCode` -> JSON. Responses after the credit check carry the credit
 * headers and any new visitor cookie. The BYOK key lives only in this request: it is never logged, stored or echoed.
 * All review logic (prompting, structured output, validation) lives in `src/core/`.
 */
export async function POST(request: NextRequest) {
  // Headers decided by the credit check (credit counts, Set-Cookie for a new visitor); empty before it and for BYOK.
  let headers: Record<string, string> = {};
  let usesByok = false;
  try {
    const read = await readJsonBody(request, MAX_BODY_BYTES);
    if (!read.ok) return read.response;

    // An invalid `byok` throws an InputError (-> 400) whose message never contains the key.
    const { input, byok } = splitByok(read.body);
    usesByok = byok !== null;

    const parsed = ReviewInputSchema.safeParse(input);
    if (!parsed.success) {
      return jsonError(parsed.error.issues[0]?.message ?? 'Invalid request', 400);
    }

    // Reads env once (throws ConfigError on invalid configuration); never returned or logged.
    const config = getConfig();
    const store = getStore(config);

    const provider = byok
      ? createProvider({ provider: byok.provider, apiKey: byok.apiKey, config })
      : createProvider({ config });

    // Consumes one demo credit unless the visitor brought a key: 429 `credits_exhausted` when a cap is reached.
    const access = await guardRunAccess(request, { config, store, byok });
    if (!access.ok) return access.response;
    headers = access.headers;

    const outcome = await reviewCode(parsed.data, { provider, signal: request.signal });

    const response: AnalyzeResponse = {
      ...outcome.result,
      simulated: outcome.simulated,
      provider: outcome.provider,
      model: outcome.model,
      usage: outcome.usage,
      ...(outcome.costUsd === undefined ? {} : { costUsd: outcome.costUsd }),
      // A BYOK review is not capped, so it reports no remaining count.
      ...(access.byok ? {} : { rateLimit: { remaining: access.remaining, limit: config.rateLimitPerDay } }),
    };
    // Defence in depth, as for BYOK streams: should a provider ever echo the visitor's key, it is redacted.
    const body = byok ? redactSecrets(response, [byok.apiKey], { cutSecrets: [byok.apiKey] }) : response;
    return Response.json(body, { status: 200, headers });
  } catch (error) {
    return withHeaders(mapError(error, usesByok), headers);
  }
}

/**
 * Maps engine errors onto the endpoint's HTTP contract. Messages are fixed strings and logs carry only error kinds or
 * names: nothing from env, SDKs or a provider message (which could quote a BYOK key) leaks. Input, configuration and
 * unexpected errors share the run guard's mapping. With BYOK, a credentials error is about the visitor's own key.
 */
function mapError(error: unknown, usesByok: boolean): Response {
  if (error instanceof ProviderError) {
    console.error(`AI provider error (${error.kind}${error.status ? `, HTTP ${error.status}` : ''})`);
    switch (error.kind) {
      case 'rate_limit':
      case 'overloaded':
        return jsonError('AI service is currently busy. Please try again in a moment.', 503);
      case 'auth':
        return usesByok
          ? jsonError('The AI provider rejected your API key. Check the key and the provider you picked.', 500)
          : jsonError('API authentication failed. Please contact support.', 500);
      case 'refusal':
        return jsonError('The AI service declined to review this code.', 500);
      default:
        return jsonError('Failed to analyze code. Please try again.', 500);
    }
  }

  if (error instanceof OutputValidationError) {
    // Issues describe the model's output (path + reason); the model never sees a BYOK key.
    console.error(`AI output failed validation after ${error.attempts} attempt(s):`, error.issues.slice(0, 5));
    return jsonError('Received invalid response from AI. Please try again.', 500);
  }

  return setupErrorResponse(error, 'analyze endpoint');
}

/**
 * Adds the credit headers to an error reply once a credit was consumed, so the client sees its remaining count and a
 * new visitor keeps the cookie the credit was charged to.
 */
function withHeaders(response: Response, headers: Record<string, string>): Response {
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
  return response;
}
