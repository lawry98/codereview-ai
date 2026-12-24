/**
 * Server-side request glue shared by every route that starts a run on the server's AI key (`/api/review`,
 * `/api/analyze`) and by `GET /api/credits` (ARCHITECTURE.md, "Web glue"): JSON body reading with a size cap, the
 * optional BYOK split, the signed visitor cookie and demo-credit checks. Credit, cookie and BYOK rules live in core
 * (`credits.ts`, `byok.ts`); this module only maps them onto HTTP.
 *
 * Web `Request`/`Response` only (no Next.js imports), so route handlers stay thin and tests need no server.
 * A BYOK key passes through `splitByok` untouched and is never logged, stored or echoed here.
 */
import {
  type Byok,
  ConfigError,
  consumeCredit,
  type CoreConfig,
  creditLimitsFromConfig,
  type CreditLimits,
  type CreditScope,
  type CreditSubject,
  createVisitorId,
  getClientIdentifier,
  hashClientIp,
  InputError,
  type KeyValueStore,
  parseByok,
  resolveSigningSecret,
  signVisitorId,
  verifyVisitorCookie,
} from '@/core';
import {
  CREDITS_LIMIT_HEADER,
  CREDITS_REMAINING_HEADER,
  type CreditsErrorBody,
  VISITOR_COOKIE,
} from '@/lib/run-protocol';

/** The visitor cookie lives a year; credits still reset every UTC day. */
export const VISITOR_COOKIE_MAX_AGE_SECONDS = 365 * 24 * 60 * 60;

/** Cookie headers longer than this are not parsed (browsers cap a cookie header at a few KiB). */
const MAX_COOKIE_HEADER_LENGTH = 8 * 1024;
/** At most this many `cr_vid` values are verified per request (stale duplicates from other paths or domains). */
const MAX_VISITOR_COOKIE_CANDIDATES = 4;

/** A JSON error reply `{ error, ...extra }`. */
export function jsonError(error: string, status: number, init: { extra?: object; headers?: HeadersInit } = {}): Response {
  return Response.json({ error, ...init.extra }, { status, headers: init.headers });
}

export type ReadJsonBodyResult = { ok: true; body: Record<string, unknown> } | { ok: false; response: Response };

/**
 * Reads a JSON object body of at most `maxBytes`: 415 unless the content type is `application/json` (any
 * parameters); 413 when the declared `content-length` or the bytes actually read exceed the cap (reading stops at the
 * cap, so a chunked upload with no or a false length is never buffered whole); 400 for malformed JSON or a body that
 * is not a JSON object.
 */
export async function readJsonBody(request: Request, maxBytes: number): Promise<ReadJsonBodyResult> {
  if (!isJsonContentType(request.headers.get('content-type'))) {
    return { ok: false, response: jsonError('Content-Type must be application/json', 415) };
  }

  const tooLarge = () => ({ ok: false as const, response: jsonError('Request body is too large', 413) });

  const declaredLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) return tooLarge();

  const raw = await readBodyText(request, maxBytes);
  if (raw === null) return tooLarge();

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return { ok: false, response: jsonError('Request body must be valid JSON', 400) };
  }

  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, response: jsonError('Request body must be a JSON object', 400) };
  }
  return { ok: true, body: body as Record<string, unknown> };
}

/** `application/json`, case-insensitive, with or without parameters such as `charset`. */
function isJsonContentType(value: string | null): boolean {
  if (!value) return false;
  return value.split(';', 1)[0].trim().toLowerCase() === 'application/json';
}

/** The body as UTF-8 text, or `null` as soon as it exceeds `maxBytes`. */
async function readBodyText(request: Request, maxBytes: number): Promise<string | null> {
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

/**
 * Separates the optional `byok` field from a request body: `input` is the body without it (for the route's own
 * validation), `byok` the parsed key or `null`. An invalid value throws core's `InputError` with a fixed message
 * that never contains the key; callers answer it with 400.
 */
export function splitByok<T extends Record<string, unknown>>(body: T): { input: Omit<T, 'byok'>; byok: Byok | null } {
  const { byok, ...input } = body;
  return { input, byok: parseByok(byok) };
}

export interface ResolvedVisitor {
  visitorId: string;
  /** A `Set-Cookie` value when a new visitor id was issued; `null` when the request's signed cookie was reused. */
  setCookie: string | null;
}

/**
 * The visitor behind a request: the id in a valid signed `cr_vid` cookie, else a new id with the `Set-Cookie` value
 * that stores it (HttpOnly, SameSite=Lax, a year, `Secure` when the request came over https).
 */
export async function resolveVisitor(request: Request, secret: string): Promise<ResolvedVisitor> {
  for (const candidate of readCookieValues(request.headers.get('cookie'), VISITOR_COOKIE)) {
    const visitorId = await verifyVisitorCookie(candidate, secret);
    if (visitorId) return { visitorId, setCookie: null };
  }

  const visitorId = createVisitorId();
  const value = await signVisitorId(visitorId, secret);
  const attributes = [
    `${VISITOR_COOKIE}=${value}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${VISITOR_COOKIE_MAX_AGE_SECONDS}`,
  ];
  if (isHttpsRequest(request)) attributes.push('Secure');
  return { visitorId, setCookie: attributes.join('; ') };
}

/** Values of every cookie called `name` in a `Cookie` header, in order (bounded). */
function readCookieValues(header: string | null, name: string): string[] {
  if (!header || header.length > MAX_COOKIE_HEADER_LENGTH) return [];
  const values: string[] = [];
  for (const pair of header.split(';')) {
    const separator = pair.indexOf('=');
    if (separator === -1 || pair.slice(0, separator).trim() !== name) continue;
    values.push(pair.slice(separator + 1).trim());
    if (values.length >= MAX_VISITOR_COOKIE_CANDIDATES) break;
  }
  return values;
}

/** True when the request URL is https or a proxy reports `x-forwarded-proto: https` (first hop). */
function isHttpsRequest(request: Request): boolean {
  const forwarded = request.headers.get('x-forwarded-proto');
  if (forwarded && forwarded.split(',', 1)[0].trim().toLowerCase() === 'https') return true;
  try {
    return new URL(request.url).protocol === 'https:';
  } catch {
    return false;
  }
}

export interface CreditContext {
  subject: CreditSubject;
  /** `Set-Cookie` value for a newly issued visitor id, else `null`. */
  setCookie: string | null;
}

/**
 * The credit subject of a request: the verified (or new) visitor id, the HMAC hash of the client IP (the raw IP is
 * never stored) and the caps from config. Both ids come from `credits.ts` itself, as `consumeCredit` requires.
 */
export async function resolveCreditContext(
  request: Request,
  config: Pick<CoreConfig, 'rateLimitPerDay' | 'demo'>,
  now?: Date,
): Promise<CreditContext> {
  const { secret } = resolveSigningSecret(config);
  const [{ visitorId, setCookie }, ipHash] = await Promise.all([
    resolveVisitor(request, secret),
    hashClientIp(getClientIdentifier(request.headers), secret),
  ]);
  return { subject: { visitorId, ipHash, limits: creditLimitsFromConfig(config), now }, setCookie };
}

export interface GuardRunAccessOptions {
  config: Pick<CoreConfig, 'rateLimitPerDay' | 'demo'>;
  store: KeyValueStore;
  /** The request's parsed BYOK value (`splitByok`); a key skips credits entirely. */
  byok: Byok | null;
  /** Current time; tests pass a fixed one. */
  now?: Date;
}

export type RunAccess =
  | { ok: true; byok: true; headers: Record<string, string> }
  | { ok: true; byok: false; remaining: number; headers: Record<string, string> }
  | { ok: false; response: Response };

/**
 * Decides whether a run may start. BYOK runs are always allowed and touch neither the store nor the cookie. Other
 * runs consume one demo credit (at start, never refunded): allowed runs get the credit headers (and Set-Cookie for a
 * new visitor) to put on the response; a reached cap answers 429 `CreditsErrorBody` with the same headers.
 */
export async function guardRunAccess(request: Request, options: GuardRunAccessOptions): Promise<RunAccess> {
  if (options.byok) {
    return { ok: true, byok: true, headers: {} };
  }

  const { subject, setCookie } = await resolveCreditContext(request, options.config, options.now);
  const result = await consumeCredit(options.store, subject);
  const remaining = result.allowed ? result.remaining : 0;
  const headers: Record<string, string> = {
    [CREDITS_REMAINING_HEADER]: String(remaining),
    [CREDITS_LIMIT_HEADER]: String(subject.limits.perVisitor),
  };
  if (setCookie) headers['Set-Cookie'] = setCookie;

  if (result.allowed) {
    return { ok: true, byok: false, remaining, headers };
  }

  const body: CreditsErrorBody = {
    error: creditsExhaustedMessage(result.scope, subject.limits, result.resetAt),
    code: 'credits_exhausted',
    scope: result.scope,
    resetAt: result.resetAt,
    byokAccepted: true,
  };
  return { ok: false, response: Response.json(body, { status: 429, headers }) };
}

/** The web surfaces' way past a reached cap (they accept BYOK and replay recorded runs). */
export const CREDITS_BYOK_ADVICE =
  'Add your own Anthropic or OpenAI API key to keep reviewing without this limit, or watch a recorded run.';

/**
 * Names the cap that was hit, when it resets and what to do instead (`advice`; by default that a personal key skips
 * it, which a surface without BYOK, such as `/api/mcp`, replaces with its own fixed text).
 */
export function creditsExhaustedMessage(
  scope: CreditScope,
  limits: CreditLimits,
  resetAt: string,
  advice: string = CREDITS_BYOK_ADVICE,
): string {
  const cap = {
    visitor: `your daily limit of ${limits.perVisitor} free live runs`,
    ip: `the daily limit of ${limits.perIp} free live runs for your network`,
    global: `the daily limit of ${limits.globalDaily} free live runs shared by all visitors`,
  }[scope];
  return (
    `Free demo runs are used up: you have reached ${cap} (${scope} limit). ` +
    `They reset at midnight UTC (${resetAt}). ` +
    advice
  );
}

/**
 * Maps an error thrown before a run starts onto a JSON reply: `InputError` -> 400 with its (fixed or input-derived,
 * never secret) message; `ConfigError` -> 500 (its message names variables, never values, and is only logged);
 * anything else -> 500, logging only the error name.
 */
export function setupErrorResponse(error: unknown, context: string): Response {
  if (error instanceof InputError) {
    return jsonError(error.message, 400);
  }
  if (error instanceof ConfigError) {
    console.error(`Configuration error in ${context}:`, error.message);
    return jsonError('Service configuration error. Please contact support.', 500);
  }
  console.error(`Unexpected error in ${context}:`, error instanceof Error ? error.name : 'non-Error value thrown');
  return jsonError('An unexpected error occurred. Please try again.', 500);
}
