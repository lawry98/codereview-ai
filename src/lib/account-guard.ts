/**
 * The one way into the account API. Every handler under `/api/account` and `/api/auth` is made here:
 *
 * - `accountRoute` for everything that needs a signed-in person,
 * - `sessionRoute`, `startSignIn` and `completeSignIn` for the four steps around a sign-in.
 *
 * A handler gets its account, its review and its input only after the checks, so there is nothing to forget: without
 * them it has nothing to work with. A test calls every route of those folders and fails for one that was made elsewhere.
 * Whatever goes wrong ends as a refusal with a fixed text; only names of errors are logged.
 *
 * Server only. Web `Request` and `Response`, no Next.js.
 */
import { z } from 'zod';

import {
  type AccountKeys,
  type AccountLimitBucket,
  type AccountsCredentials,
  accountsCredentials,
  accountsEnabled,
  accountsOrigin,
  type AccountStore,
  addressSubject,
  beginSignIn,
  ConfigError,
  CoreError,
  type CoreConfig,
  countRequest,
  deriveAccountKeys,
  findHistoryEntry,
  FINDING_ID_PATTERN,
  finishSignIn,
  getClientIdentifier,
  getConfig,
  getStore,
  type HistoryEntry,
  isShareId,
  type LiveSession,
  openSignInFlow,
  RECORD_ID_PATTERN,
  resolveSession,
  SESSION_DAYS,
  SIGN_IN_FLOW_SECONDS,
  SourceError,
  type UserTokenFailure,
} from '@/core';
import {
  ACCOUNT_ERRORS,
  type AccountErrorBody,
  type AccountErrorCode,
  RETURN_TO_FIELD,
  type SessionBody,
  SIGN_IN_CALLBACK_PATH,
  SIGN_IN_PATH,
  SIGN_IN_REASON_PARAM,
  type SignInReason,
  SIGNED_IN_COOKIE,
  type Viewer,
} from '@/lib/account-protocol';
import { readJsonBody } from '@/lib/run-guard';

/* ---- What a handler gets ------------------------------------------------------------------------------------------ */

/** A request that passed every check. Fits `UserTokenDeps` of core. */
export interface AccountContext {
  /** Holds every secret of the server. Not enumerable, so printing, spreading or serialising the context leaves it out. */
  readonly config: CoreConfig;
  store: AccountStore;
  keys: AccountKeys;
  /** Where the app runs: `https://reviews.example.com`. */
  origin: string;
  session: LiveSession;
  /** When the request arrived. */
  now: Date;
}

/**
 * What a part of the address is. The guard checks its form, and that it is the person's own:
 *
 * - `run`: a review in the person's history, handed over as `run`. Any other id is `not_found`.
 * - `optional-run`: the same, but `run` is null when the review is not theirs.
 * - `finding`: a finding that was kept in that `run`.
 * - `comment`: only the form of a comment id.
 */
export type RouteParamKind = 'run' | 'optional-run' | 'finding' | 'comment';
type ParamKinds = Readonly<Record<string, RouteParamKind>>;

type RunOf<P extends ParamKinds> = 'run' extends P[keyof P]
  ? HistoryEntry
  : 'optional-run' extends P[keyof P]
    ? HistoryEntry | null
    : undefined;

export interface AccountInput<P extends ParamKinds, S extends z.ZodRawShape | null> {
  ctx: AccountContext;
  params: { [K in keyof P]: string };
  run: RunOf<P>;
  body: S extends z.ZodRawShape ? z.output<z.ZodObject<S, z.core.$strict>> : undefined;
  /** Unchecked, like everything after the `?`. */
  query: URLSearchParams;
  /** Aborted when the person goes away. */
  signal: AbortSignal;
}

/** A handler as Next.js calls it. */
export type AccountRouteHandler = (
  request: Request,
  context?: { params: Promise<Record<string, string | string[] | undefined>> },
) => Promise<Response>;

type ChangingMethod = 'POST' | 'PUT' | 'PATCH' | 'DELETE';

interface ReadOptions<P extends ParamKinds> {
  /** `github` when the answer comes from GitHub. */
  bucket: 'read' | 'github';
  /** One entry for every `[name]` in the folder of the route. */
  params?: P;
}

interface ChangeOptions<P extends ParamKinds, S extends z.ZodRawShape | null> {
  bucket: 'write' | 'github' | 'post';
  params?: P;
  /** The fields of the JSON body; any other field is refused. Null for a request without a body. */
  body: S;
}

/* ---- Routes ------------------------------------------------------------------------------------------------------- */

const MAX_BODY_BYTES = 16 * 1024;
const READING_METHODS = ['GET', 'HEAD'];

/** Which handlers were made here. */
const guarded = new WeakSet<AccountRouteHandler>();

/** For the test that no route of the account API goes without. */
export function isGuardedRoute(handler: unknown): boolean {
  return typeof handler === 'function' && guarded.has(handler as AccountRouteHandler);
}

/** Every answer is private and never kept, whoever made it, and a failure says nothing about its cause. */
function guard(handle: AccountRouteHandler): AccountRouteHandler {
  const handler: AccountRouteHandler = async (request, context) => {
    try {
      return keepPrivate(await handle(request, context));
    } catch (error) {
      return failure(error);
    }
  };
  guarded.add(handler);
  return handler;
}

/**
 * A handler for signed-in people. The result has the method as its only property, so a route cannot be exported under
 * another method than the one it was checked for:
 *
 *     export const { PUT } = accountRoute('PUT', { bucket: 'write', params: {...}, body: {...} }, async ({ ctx, run }) => ...);
 *
 * In this order: accounts are on (404), the `Origin` is ours unless the request only reads (403), a valid session (401),
 * the limit of the bucket (429), the address and whose review it is (404), the body (400).
 */
export function accountRoute<const P extends ParamKinds = Record<never, never>>(
  method: 'GET',
  options: ReadOptions<P>,
  handle: (input: AccountInput<P, null>) => Promise<Response>,
): { GET: AccountRouteHandler };
export function accountRoute<
  M extends ChangingMethod,
  S extends z.ZodRawShape | null,
  const P extends ParamKinds = Record<never, never>,
>(
  method: M,
  options: ChangeOptions<P, S>,
  handle: (input: AccountInput<P, S>) => Promise<Response>,
): { [K in M]: AccountRouteHandler };
export function accountRoute(
  method: 'GET' | ChangingMethod,
  options: { bucket: AccountLimitBucket; params?: ParamKinds; body?: z.ZodRawShape | null },
  // The overloads say what a handler gets; which of them was used is not known here.
  handle: (input: never) => Promise<Response>,
): { [K in 'GET' | ChangingMethod]?: AccountRouteHandler } {
  const kinds = Object.entries(options.params ?? {});
  const runParam = kinds.find(([, kind]) => kind === 'run' || kind === 'optional-run');
  if (runParam === undefined && kinds.some(([, kind]) => kind === 'finding')) {
    throw new TypeError('A finding needs its run in the same address.');
  }
  const schema = options.body ? z.strictObject(options.body) : null;

  const handler = guard(async (request, context) => {
    // Next.js answers HEAD with the handler for GET.
    if (request.method !== method && !(method === 'GET' && request.method === 'HEAD')) return accountError('not_found');
    const access = await requireAccount(request, options.bucket);
    if (!access.ok) return access.response;
    const { ctx } = access;

    const params: Record<string, string> = {};
    const given = (await context?.params) ?? {};
    for (const [name, kind] of kinds) {
      const value = given[name];
      if (typeof value !== 'string' || !hasForm(kind, value)) return accountError('not_found');
      params[name] = value;
    }
    const run =
      runParam && (await findHistoryEntry(ctx.store, ctx.session.accountId, params[runParam[0]], ctx.now));
    if (run === null && runParam?.[1] === 'run') return accountError('not_found');
    const isKept = (findingId: string) => run?.findingIds.includes(findingId) === true;
    if (kinds.some(([name, kind]) => kind === 'finding' && !isKept(params[name]))) return accountError('not_found');

    let body: Record<string, unknown> | undefined;
    if (schema !== null) {
      const read = await readBody(request, schema);
      if (!read.ok) return read.response;
      body = read.body;
    }
    const query = new URL(request.url).searchParams;
    return handle({ ctx, params, run, body, query, signal: request.signal } as never);
  });
  return { [method]: handler };
}

/** The checks that do not depend on the route. */
async function requireAccount(
  request: Request,
  bucket: AccountLimitBucket,
): Promise<{ ok: true; ctx: AccountContext } | { ok: false; response: Response }> {
  const refuse = (response: Response) => ({ ok: false as const, response });
  const accounts = openAccounts(request);
  if (accounts === null) return refuse(accountError('not_found'));
  if (!READING_METHODS.includes(request.method) && !isOwnOrigin(request, accounts.origin)) {
    return refuse(accountError('bad_origin'));
  }
  const session = await readSession(request, accounts);
  if (session === null) return refuse(accountError('signed_out'));
  const limit = await countRequest(accounts.store, bucket, session.accountId, accounts.now);
  if (!limit.allowed) return refuse(accountError('rate_limited', { retryAfterSeconds: limit.retryAfterSeconds }));
  return { ok: true, ctx: contextOf(accounts, session) };
}

function hasForm(kind: RouteParamKind, value: string): boolean {
  if (kind === 'finding') return FINDING_ID_PATTERN.test(value);
  return kind === 'comment' ? RECORD_ID_PATTERN.test(value) : isShareId(value);
}

async function readBody(
  request: Request,
  schema: z.ZodObject,
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; response: Response }> {
  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) {
    const { error } = (await read.response.json()) as { error: string };
    return { ok: false, response: accountError('invalid', { error }) };
  }
  // The texts of a route's own rules come first; these stand in for the ones of the library.
  const parsed = schema.safeParse(read.body, {
    error: (issue) =>
      issue.code === 'unrecognized_keys'
        ? 'The request has a field that does not belong there.'
        : `The field "${issue.path?.join('.')}" is missing or not valid.`,
  });
  if (parsed.success) return { ok: true, body: parsed.data };
  return { ok: false, response: accountError('invalid', { error: parsed.error.issues[0]?.message }) };
}

/**
 * `GET /api/auth/session`: always 200, and `viewerOf` says what the page may know about a signed-in person. The cookies
 * of a session that is over are removed. When the store does not answer they stay, because nobody knows then.
 */
export function sessionRoute(viewerOf: (ctx: AccountContext) => Promise<Viewer>): { GET: AccountRouteHandler } {
  const GET = guard(async (request) => {
    const accounts = openAccounts(request);
    if (accounts === null) return accountJson<SessionBody>({ enabled: false });
    const { origin } = accounts;
    const session = await readSession(request, accounts);
    if (session === null) {
      const isLeft = [sessionCookieName(origin), SIGNED_IN_COOKIE].some((name) => readCookies(request, name).length > 0);
      const cookies = isLeft ? signedOutCookies(origin) : [];
      return accountJson<SessionBody>({ enabled: true, origin, viewer: null }, { cookies });
    }
    return accountJson<SessionBody>({ enabled: true, origin, viewer: await viewerOf(contextOf(accounts, session)) });
  });
  return { GET };
}

/** `POST /api/auth/github/start`: a form of our own page, answered with the way to GitHub. */
export const startSignIn: AccountRouteHandler = guard(async (request) => {
  const accounts = openAccounts(request);
  if (accounts === null || request.method !== 'POST') return accountError('not_found');
  const { credentials, keys, now, origin } = accounts;
  if (!isOwnOrigin(request, origin)) return accountError('bad_origin');
  const returnTo = safeReturnTo(await readReturnTo(request), origin);
  return signInStep(accounts, request, 'sign-in', returnTo, async () => {
    const redirectUri = origin + SIGN_IN_CALLBACK_PATH;
    const { location, sealedFlow } = beginSignIn({ clientId: credentials.clientId, keys, redirectUri, returnTo, now });
    return redirectTo(location, [flowCookie(origin, sealedFlow, SIGN_IN_FLOW_SECONDS)]);
  });
});

/**
 * `GET /api/auth/github/callback`: where GitHub sends people back. The one GET that changes something: what protects it is
 * the sealed cookie of the browser that began, which is good for one answer.
 */
export const completeSignIn: AccountRouteHandler = guard(async (request) => {
  const accounts = openAccounts(request);
  if (accounts === null || request.method !== 'GET') return accountError('not_found');
  const { credentials, keys, now, origin } = accounts;
  const flow = openSignInFlow(keys, readCookie(request, flowCookieName(origin)), now);
  const returnTo = safeReturnTo(flow?.returnTo, origin);
  const response = await signInStep(accounts, request, 'sign-in-return', returnTo, async () => {
    const result = await finishSignIn(accounts, {
      credentials,
      flow,
      params: new URL(request.url).searchParams,
      redirectUri: origin + SIGN_IN_CALLBACK_PATH,
      previous: await readSession(request, accounts),
    });
    return result.ok
      ? redirectTo(origin + returnTo, signedInCookies(origin, result.cookieValue))
      : signInFailed(origin, result.reason, returnTo);
  });
  response.headers.append('Set-Cookie', flowCookie(origin, '', 0));
  return response;
});

/** People are looking at these answers, so every failure leads back to the sign-in page. */
async function signInStep(
  accounts: OpenAccounts,
  request: Request,
  bucket: AccountLimitBucket,
  returnTo: string,
  step: () => Promise<Response>,
): Promise<Response> {
  const { keys, now, origin, store } = accounts;
  try {
    const subject = addressSubject(keys, getClientIdentifier(request.headers));
    const limit = await countRequest(store, bucket, subject, now);
    return limit.allowed ? await step() : signInFailed(origin, 'busy', returnTo);
  } catch (error) {
    console.error('A sign-in failed:', describeError(error));
    return signInFailed(origin, 'failed', returnTo);
  }
}

function signInFailed(origin: string, reason: SignInReason, returnTo: string): Response {
  const query = new URLSearchParams({ [SIGN_IN_REASON_PARAM]: reason, [RETURN_TO_FIELD]: returnTo });
  return redirectTo(`${origin}${SIGN_IN_PATH}?${query}`);
}

/** The field of the sign-in form. A body that is too long, or no form, has none. */
async function readReturnTo(request: Request): Promise<string | null> {
  const type = request.headers.get('content-type') ?? '';
  if (!/^application\/x-www-form-urlencoded\s*(?:;|$)/i.test(type) || request.body === null) return null;
  const decoder = new TextDecoder();
  let text = '';
  for await (const chunk of request.body as unknown as AsyncIterable<Uint8Array>) {
    text += decoder.decode(chunk, { stream: true });
    if (text.length > MAX_BODY_BYTES) return null;
  }
  return new URLSearchParams(text).get(RETURN_TO_FIELD);
}

/* ---- Outside the account API -------------------------------------------------------------------------------------- */

/**
 * Who started a review, for `/api/review`, which works for everybody: null when accounts are off, nobody is signed in, or
 * the request does not come from our own page. Never throws and never refuses.
 */
export async function optionalAccount(request: Request, config: CoreConfig): Promise<AccountContext | null> {
  try {
    const accounts = openAccounts(request, config);
    if (accounts === null || !isOwnOrigin(request, accounts.origin)) return null;
    const session = await readSession(request, accounts);
    return session === null ? null : contextOf(accounts, session);
  } catch (error) {
    console.error('Could not read who is signed in:', describeError(error));
    return null;
  }
}

/**
 * For the pages of accounts: `enabled: false` is `notFound()`. Pages get no more than this from the server; what is private
 * comes from the API. `requestHeaders` is what `headers()` of Next.js gives.
 */
export async function readPageAccess(
  requestHeaders: Pick<Headers, 'get'>,
): Promise<{ enabled: false } | { enabled: true; signedIn: boolean }> {
  // Only development looks at this address. In production the origin is a setting.
  const scheme = requestHeaders.get('x-forwarded-proto') === 'https' ? 'https' : 'http';
  const address = `${scheme}://${requestHeaders.get('host')}/`;
  let accounts: OpenAccounts | null = null;
  try {
    const request = new Request(URL.canParse(address) ? address : 'http://localhost/', {
      headers: { cookie: requestHeaders.get('cookie') ?? '' },
    });
    accounts = openAccounts(request);
    return accounts === null
      ? { enabled: false }
      : { enabled: true, signedIn: (await readSession(request, accounts)) !== null };
  } catch (error) {
    console.error('Could not read who is signed in:', describeError(error));
    // The store was asked, so the cookie is one of ours. The page asks again itself and says that it does not work.
    return accounts === null ? { enabled: false } : { enabled: true, signedIn: true };
  }
}

/* ---- Accounts, origin and session --------------------------------------------------------------------------------- */

type OpenAccounts = Omit<AccountContext, 'session'> & { credentials: AccountsCredentials };

/** Null while accounts are off. Throws `ConfigError` when the configuration cannot be read. */
function openAccounts(request: Request, config: CoreConfig = getConfig()): OpenAccounts | null {
  if (!accountsEnabled(config)) return null;
  const credentials = accountsCredentials(config);
  const origin = appOrigin(config, request);
  if (credentials === null || origin === null) return null;
  const keys = deriveAccountKeys(credentials.sessionSecret);
  return { config, credentials, store: getStore(config), keys, origin, now: new Date() };
}

function contextOf({ config, store, keys, origin, now }: OpenAccounts, session: LiveSession): AccountContext {
  return Object.defineProperty({ store, keys, origin, session, now }, 'config', { value: config }) as AccountContext;
}

/** The origin of `PUBLIC_BASE_URL`. Only in development may the request say where it is. */
export function appOrigin(config: Pick<CoreConfig, 'publicBaseUrl' | 'production'>, request: Request): string | null {
  return accountsOrigin(config) ?? (config.production ? null : new URL(request.url).origin);
}

/** Browsers send `Origin` with everything but plain reads, and no page can change it. None at all counts as foreign. */
function isOwnOrigin(request: Request, origin: string): boolean {
  return request.headers.get('origin') === origin;
}

function readSession(request: Request, { keys, now, origin, store }: OpenAccounts): Promise<LiveSession | null> {
  return resolveSession(store, keys, readCookie(request, sessionCookieName(origin)), now);
}

const MAX_RETURN_TO_LENGTH = 500;
/** The API is no page, and the sign-in page would lead to itself. */
const NOT_A_PLACE = /^\/(?:api|sign-in)(?:\/|$)/i;

/**
 * The path on this site to go to after signing in, or `/` for anything else. The address is parsed first and the result is
 * judged, because `/.//evil.com` and `/x/../api/...` only show then where they lead. Put `origin` in front of it.
 */
export function safeReturnTo(raw: unknown, origin: string): string {
  // The parser reads `\` as `/` and drops tabs and line ends without a word.
  if (typeof raw !== 'string' || raw.length > MAX_RETURN_TO_LENGTH || !/^\/[^\\\p{Cc}]*$/u.test(raw)) return '/';
  try {
    const url = new URL(raw, origin);
    const path = decodeURIComponent(url.pathname);
    if (url.origin !== origin || url.pathname.startsWith('//') || NOT_A_PLACE.test(path)) return '/';
    const result = url.pathname + url.search + url.hash;
    return result.length > MAX_RETURN_TO_LENGTH ? '/' : result;
  } catch {
    return '/';
  }
}

/* ---- Cookies ------------------------------------------------------------------------------------------------------ */

const SESSION_SECONDS = SESSION_DAYS * 24 * 60 * 60;
/** Browsers stop far below this. */
const MAX_COOKIE_HEADER_LENGTH = 16 * 1024;

/** With this prefix a browser takes the cookie from this very host only, not from a neighbour under the same domain. */
const hostName = (name: string, origin: string): string => (origin.startsWith('https:') ? `__Host-${name}` : name);
const sessionCookieName = (origin: string): string => hostName('cr_session', origin);
const flowCookieName = (origin: string): string => hostName('cr_oauth', origin);

function cookie(origin: string, name: string, value: string, maxAge: number, readable = false): string {
  const attributes = [`${name}=${value}`, 'Path=/', 'SameSite=Lax', `Max-Age=${maxAge}`];
  if (!readable) attributes.push('HttpOnly');
  if (origin.startsWith('https:')) attributes.push('Secure');
  return attributes.join('; ');
}

const flowCookie = (origin: string, sealedFlow: string, maxAge: number): string =>
  cookie(origin, flowCookieName(origin), sealedFlow, maxAge);

function signedInCookies(origin: string, cookieValue: string): string[] {
  return [
    cookie(origin, sessionCookieName(origin), cookieValue, SESSION_SECONDS),
    cookie(origin, SIGNED_IN_COOKIE, '1', SESSION_SECONDS, true),
  ];
}

/** `cookies` for the answer that ends a session: signing out, and deleting all data. */
export function signedOutCookies(origin: string): string[] {
  return [cookie(origin, sessionCookieName(origin), '', 0), cookie(origin, SIGNED_IN_COOKIE, '', 0, true)];
}

function readCookies(request: Request, name: string): string[] {
  const header = request.headers.get('cookie') ?? '';
  if (header.length > MAX_COOKIE_HEADER_LENGTH) return [];
  const pairs = header.split(';').map((pair) => [pair.split('=', 1)[0].trim(), pair.slice(pair.indexOf('=') + 1).trim()]);
  return pairs.filter(([key]) => key === name).map(([, value]) => value);
}

/** Two cookies of one name: one of them is not from here, and nobody can say which. That counts as none. */
function readCookie(request: Request, name: string): string | null {
  const values = readCookies(request, name);
  return values.length === 1 ? values[0] : null;
}

/* ---- Answers ------------------------------------------------------------------------------------------------------ */

interface AnswerInit {
  status?: number;
  /** `Set-Cookie` values. */
  cookies?: readonly string[];
}

/** `accountJson<SettingsBody>({ ... })` */
export function accountJson<T>(body: T, { status = 200, cookies = [] }: AnswerInit = {}): Response {
  return withCookies(keepPrivate(Response.json(body, { status })), cookies);
}

/** 204, for a change that has nothing to tell. */
export function accountDone({ cookies = [] }: Pick<AnswerInit, 'cookies'> = {}): Response {
  return withCookies(keepPrivate(new Response(null, { status: 204 })), cookies);
}

/**
 * A refusal, with status and text from the protocol. `invalid` needs an `error` of its own; `movedTo` is only for `moved`.
 * Nothing else can get into the body.
 */
export function accountError(
  code: AccountErrorCode,
  extra: { error?: string; movedTo?: string | null; retryAfterSeconds?: number } = {},
): Response {
  const { status, message } = ACCOUNT_ERRORS[code];
  const body: AccountErrorBody = { error: extra.error ?? message, code };
  if (code === 'moved') body.movedTo = extra.movedTo ?? null;
  const response = keepPrivate(Response.json(body, { status }));
  if (extra.retryAfterSeconds !== undefined) response.headers.set('Retry-After', String(extra.retryAfterSeconds));
  return response;
}

/** The refusal for `getUserToken` and `withUserClient` without a token. */
export function accountTokenError({ reason }: UserTokenFailure): Response {
  return accountError(reason === 'reauth' ? 'github_reauth' : 'unavailable');
}

/** `location` must be absolute. */
function redirectTo(location: string, cookies: readonly string[] = []): Response {
  return withCookies(keepPrivate(new Response(null, { status: 303, headers: { Location: location } })), cookies);
}

/** A copy, because the headers of some responses cannot be changed. */
function keepPrivate(response: Response): Response {
  const copy = new Response(response.body, response);
  copy.headers.set('Cache-Control', 'private, no-store');
  copy.headers.set('Vary', 'Cookie');
  return copy;
}

function withCookies(response: Response, cookies: readonly string[]): Response {
  for (const value of cookies) response.headers.append('Set-Cookie', value);
  return response;
}

function failure(error: unknown): Response {
  if (error instanceof SourceError && error.kind === 'rate_limit') return accountError('github_limited');
  console.error('An account request failed:', describeError(error));
  return accountError('unavailable');
}

/**
 * What a log may have: messages of the store's client quote whole commands, and those of others are not ours to trust.
 * A `ConfigError` names variables, never values.
 */
function describeError(error: unknown): string {
  if (error instanceof ConfigError) return error.message;
  if (error instanceof CoreError) return error.code;
  return error instanceof Error ? error.name : 'unknown';
}
