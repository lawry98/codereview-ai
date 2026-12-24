import { after } from 'next/server';

import {
  type CoreConfig,
  getConfig,
  getStore,
  githubAppStatus,
  handleAppReview,
  type KeyValueStore,
  MAX_WEBHOOK_BODY_BYTES,
  parseWebhookEvent,
  type PullRequestWebhookEvent,
  verifyWebhookSignature,
} from '@/core';
import { jsonError, setupErrorResponse } from '@/lib/run-guard';

// `handleAppReview` signs App JWTs with `node:crypto` and uses Octokit and the provider SDKs.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// Same budget as /api/review: the deferred review runs inside this invocation's `after()` (P5-plan-20).
export const maxDuration = 300;

const NOT_CONFIGURED_MESSAGE = 'The GitHub App is not configured.';
const INVALID_SIGNATURE_MESSAGE = 'Invalid signature.';
const TOO_LARGE_MESSAGE = 'Request body is too large.';
const INVALID_JSON_MESSAGE = 'Request body must be valid JSON.';

/** GitHub sends a GUID; anything else is left out of the logs rather than echoed. */
const DELIVERY_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;

/**
 * POST /api/github/webhook
 * The GitHub App's webhook (P5-plan-05, -18, -20). Answers in milliseconds and defers the review with `after()`.
 * Order: `Content-Length` over `MAX_WEBHOOK_BODY_BYTES` -> 413; configuration (ConfigError -> 500 generic); App not
 * configured -> 503 (the missing variable names are logged, never returned); raw body read as bytes with the same
 * cap (413) and never parsed before `verifyWebhookSignature` over those exact bytes (false -> 401); JSON (400);
 * `parseWebhookEvent`: `ping` -> 200, ignored events and actions -> 202 with the fixed reason, `pull_request`
 * opened/synchronize -> 202 and `after(handleAppReview)`, which claims, reviews and posts (and never rejects).
 * Responses carry fixed texts only: never a secret, the signature or payload text. Logs carry a validated
 * `X-GitHub-Delivery` id and codes. All review logic lives in `src/core/`.
 */
export async function POST(request: Request): Promise<Response> {
  const delivery = deliveryTag(request.headers.get('x-github-delivery'));
  try {
    if (declaredLength(request) > MAX_WEBHOOK_BODY_BYTES) return tooLarge(delivery);

    // Reads env once (throws ConfigError on invalid configuration); never returned or logged.
    const config = getConfig();
    const app = githubAppStatus(config);
    if (!app.configured) {
      // Names only (never values), and only in the log: the reply does not say what is missing.
      console.error(`GitHub webhook refused${delivery}: not_configured (missing ${app.missing.join(', ')})`);
      return jsonError(NOT_CONFIGURED_MESSAGE, 503);
    }

    const raw = await readBodyBytes(request, MAX_WEBHOOK_BODY_BYTES);
    if (raw === null) return tooLarge(delivery);

    // The exact bytes GitHub signed: decoding first would drop a BOM or replace invalid UTF-8 (P5-T04 note).
    const secret = config.githubApp.webhookSecret ?? '';
    if (!(await verifyWebhookSignature(secret, raw, request.headers.get('x-hub-signature-256')))) {
      console.warn(`GitHub webhook refused${delivery}: invalid_signature`);
      return jsonError(INVALID_SIGNATURE_MESSAGE, 401);
    }

    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    } catch {
      console.warn(`GitHub webhook refused${delivery}: invalid_json`);
      return jsonError(INVALID_JSON_MESSAGE, 400);
    }

    const event = parseWebhookEvent(request.headers.get('x-github-event'), payload);
    if (event.type === 'ping') {
      console.info(`GitHub webhook ping${delivery}.`);
      return Response.json({ ok: true });
    }
    if (event.type === 'ignored') {
      // `reason` is one of four fixed codes, never payload text.
      console.info(`GitHub webhook ignored${delivery}: ${event.reason}`);
      return Response.json({ status: 'ignored', reason: event.reason }, { status: 202 });
    }

    // Built here (lazy, no network) so a store problem answers 500 instead of vanishing inside `after()`.
    const store = getStore(config);
    after(() => runAppReview(event, config, store));
    console.info(`GitHub webhook accepted${delivery}: pull_request ${event.action}`);
    return Response.json({ status: 'accepted' }, { status: 202 });
  } catch (error) {
    return setupErrorResponse(error, 'GitHub webhook');
  }
}

/** GitHub only POSTs deliveries. */
export function GET(): Response {
  return jsonError('Method not allowed.', 405, { headers: { Allow: 'POST' } });
}

/**
 * The deferred review. `handleAppReview` logs its own outcome line and never rejects; the catch only keeps a broken
 * contract from becoming an unobservable rejection inside `after()`.
 */
async function runAppReview(event: PullRequestWebhookEvent, config: CoreConfig, store: KeyValueStore): Promise<void> {
  try {
    await handleAppReview(event, { config, store });
  } catch {
    console.error('GitHub App review failed: internal_error');
  }
}

/** ` (delivery <id>)` for a well-formed `X-GitHub-Delivery`, else '' (the header is never logged unchecked). */
function deliveryTag(id: string | null): string {
  return id !== null && DELIVERY_ID_PATTERN.test(id) ? ` (delivery ${id})` : '';
}

/** The declared `Content-Length`, or 0 when absent or not a number (the capped read still applies). */
function declaredLength(request: Request): number {
  const length = Number(request.headers.get('content-length'));
  return Number.isFinite(length) ? length : 0;
}

function tooLarge(delivery: string): Response {
  console.warn(`GitHub webhook refused${delivery}: body_too_large`);
  return jsonError(TOO_LARGE_MESSAGE, 413);
}

/**
 * The raw body bytes, or null as soon as they exceed `maxBytes`: reading stops at the cap, so a chunked upload with
 * no or a false `Content-Length` is never buffered whole.
 */
async function readBodyBytes(request: Request, maxBytes: number): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array(0);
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
  return bytes;
}
