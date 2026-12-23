import { createHmac, generateKeyPairSync } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// `after()` only records its task here: the test decides when (and whether) the deferred review runs.
const deferred = vi.hoisted(() => ({ tasks: [] as Array<() => unknown> }));

vi.mock('next/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next/server')>();
  return {
    ...actual,
    after: vi.fn((task: () => unknown) => {
      deferred.tasks.push(task);
    }),
  };
});

// `handleAppReview` is replaced (T08 tests it end to end); verification and parsing stay real but observable.
vi.mock('@/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/core')>();
  return {
    ...actual,
    handleAppReview: vi.fn(async () => ({ status: 'skipped', reason: 'duplicate' })),
    parseWebhookEvent: vi.fn(actual.parseWebhookEvent),
    verifyWebhookSignature: vi.fn(actual.verifyWebhookSignature),
  };
});

import { after } from 'next/server';

import {
  getStore,
  handleAppReview,
  MAX_WEBHOOK_BODY_BYTES,
  parseWebhookEvent,
  resetStoreForTests,
  verifyWebhookSignature,
} from '@/core';

import { dynamic, GET, maxDuration, POST, runtime } from './route';

const URL_PATH = 'http://localhost/api/github/webhook';

// Runtime-only credentials (P5 rules): an RSA key generated per file, secrets assembled with `join`.
const PRIVATE_KEY = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
}).privateKey;
const KEY_LINES = PRIVATE_KEY.split('\n').filter((line) => line !== '' && !line.startsWith('-----'));
const WEBHOOK_SECRET = ['route', 'webhook', 'secret', 'Rt7'.repeat(5)].join('-');
const OTHER_SECRET = ['route', 'webhook', 'secret', 'Zz9'.repeat(5)].join('-');
const APP_ID = '918273';

/** Every variable the route reads; each test starts from these, whatever the host environment has. */
const ENV_VARS = [
  'AI_PROVIDER',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'UPSTASH_REDIS_REST_URL',
  'UPSTASH_REDIS_REST_TOKEN',
  'DEMO_SIGNING_SECRET',
  'GITHUB_TOKEN',
  'GITHUB_APP_ID',
  'GITHUB_APP_PRIVATE_KEY',
  'GITHUB_APP_WEBHOOK_SECRET',
  'GITHUB_APP_REVIEW_MODE',
  'GITHUB_APP_DAILY_LIMIT',
] as const;

const HEAD_SHA = '6dcb09b5b57875f334f61aebed695e2e4193db5e';
const PR_TITLE = 'Route test title that must never be logged or returned';

/** Hand-written from the GitHub webhook docs `pull_request` payload shape (not recorded); extra fields included. */
function pullRequestPayload(action: string): Record<string, unknown> {
  return {
    action,
    number: 7,
    pull_request: {
      number: 7,
      state: 'open',
      title: PR_TITLE,
      body: 'PR body text that must never be logged or returned.',
      user: { login: 'octocat', id: 1, type: 'User' },
      draft: false,
      head: { ref: 'feature', sha: HEAD_SHA },
      base: { ref: 'main', sha: '9049f1265b7d61be4a8904a9a27120d2064dab3b' },
    },
    repository: {
      id: 1296269,
      name: 'hello-world',
      full_name: 'octo-org/hello-world',
      private: false,
      owner: { login: 'octo-org', id: 2, type: 'Organization' },
    },
    sender: { login: 'octocat', id: 1, type: 'User' },
    installation: { id: 12345 },
  };
}

/** Hand-written from the GitHub webhook docs `ping` payload shape (not recorded). */
const PING_PAYLOAD = { zen: 'Keep it logically awesome.', hook_id: 109948940, hook: { type: 'App', active: true } };

const EXPECTED_OPENED_EVENT = {
  type: 'pull_request',
  action: 'opened',
  installationId: 12345,
  owner: 'octo-org',
  repo: 'hello-world',
  number: 7,
  headSha: HEAD_SHA,
  private: false,
  draft: false,
};

function sign(secret: string, body: string | Uint8Array): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

function setAppEnv(vars: Partial<Record<(typeof ENV_VARS)[number], string>> = {}): void {
  vi.stubEnv('GITHUB_APP_ID', APP_ID);
  vi.stubEnv('GITHUB_APP_PRIVATE_KEY', PRIVATE_KEY);
  vi.stubEnv('GITHUB_APP_WEBHOOK_SECRET', WEBHOOK_SECRET);
  for (const [name, value] of Object.entries(vars)) vi.stubEnv(name, value);
}

interface Delivery {
  body: string | Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array>;
  event?: string | null;
  signature?: string | null;
  headers?: Record<string, string>;
}

function webhookRequest({ body, event = 'pull_request', signature, headers = {} }: Delivery): Request {
  const all: Record<string, string> = {
    'content-type': 'application/json',
    'x-github-delivery': '72d3162e-cc78-11e3-81ab-4c9367dc0958',
    ...headers,
  };
  if (event !== null) all['x-github-event'] = event;
  if (signature !== undefined && signature !== null) all['x-hub-signature-256'] = signature;
  const init: RequestInit & { duplex?: 'half' } = { method: 'POST', body, headers: all };
  if (body instanceof ReadableStream) init.duplex = 'half';
  return new Request(URL_PATH, init);
}

/** A delivery signed with the configured secret over the exact body. */
function signedRequest(
  body: string | Uint8Array<ArrayBuffer>,
  event: string | null = 'pull_request',
  headers: Record<string, string> = {}
): Request {
  return webhookRequest({ body, event, signature: sign(WEBHOOK_SECRET, body), headers });
}

const responseTexts: string[] = [];

async function call(request: Request): Promise<{ status: number; text: string; body: unknown; headers: Headers }> {
  const res = await POST(request);
  const text = await res.text();
  responseTexts.push(text);
  return { status: res.status, text, body: JSON.parse(text), headers: res.headers };
}

let logs: string[] = [];

function captureLogs(): void {
  logs = [];
  for (const level of ['info', 'warn', 'error', 'log', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    });
  }
}

/** A readable stream of `total` bytes in 64 KiB chunks, with no `Content-Length` attached to the request. */
function streamOf(total: number): ReadableStream<Uint8Array> {
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= total) {
        controller.close();
        return;
      }
      const size = Math.min(65_536, total - sent);
      controller.enqueue(new Uint8Array(size).fill(0x20));
      sent += size;
    },
  });
}

beforeEach(() => {
  for (const name of ENV_VARS) vi.stubEnv(name, undefined);
  setAppEnv();
  resetStoreForTests();
  deferred.tasks = [];
  vi.clearAllMocks();
  captureLogs();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetStoreForTests();
});

describe('route config', () => {
  it('runs on Node.js, is never cached and allows the deferred review 300 s', () => {
    expect(runtime).toBe('nodejs');
    expect(dynamic).toBe('force-dynamic');
    expect(maxDuration).toBe(300);
  });

  it('answers GET with 405 and Allow: POST', async () => {
    const res = GET();
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('POST');
    expect(await res.json()).toEqual({ error: 'Method not allowed.' });
  });
});

describe('POST /api/github/webhook pull_request', () => {
  it('accepts a signed opened event with 202, then the after() task reviews it with the config and store', async () => {
    const res = await call(signedRequest(JSON.stringify(pullRequestPayload('opened'))));

    expect(res.status).toBe(202);
    expect(res.body).toEqual({ status: 'accepted' });
    expect(after).toHaveBeenCalledTimes(1);
    expect(deferred.tasks).toHaveLength(1);
    // The response is complete before the deferred task has run.
    expect(handleAppReview).not.toHaveBeenCalled();

    await deferred.tasks[0]();

    expect(handleAppReview).toHaveBeenCalledTimes(1);
    const [event, deps] = vi.mocked(handleAppReview).mock.calls[0];
    expect(event).toEqual(EXPECTED_OPENED_EVENT);
    expect(Object.keys(deps).sort()).toEqual(['config', 'store']);
    expect(deps.config.githubApp).toMatchObject({ appId: APP_ID, webhookSecret: WEBHOOK_SECRET });
    expect(deps.store).toBe(getStore());
    expect(deps.store.kind).toBe('memory');
    expect(logs).toContain(
      'GitHub webhook accepted (delivery 72d3162e-cc78-11e3-81ab-4c9367dc0958): pull_request opened'
    );
  });

  it('accepts a signed synchronize event', async () => {
    const res = await call(signedRequest(JSON.stringify(pullRequestPayload('synchronize'))));

    expect(res.status).toBe(202);
    expect(res.body).toEqual({ status: 'accepted' });
    expect(deferred.tasks).toHaveLength(1);
    await deferred.tasks[0]();
    expect(vi.mocked(handleAppReview).mock.calls[0][0]).toEqual({ ...EXPECTED_OPENED_EVENT, action: 'synchronize' });
  });

  it.each([
    ['closed', 'pull_request', pullRequestPayload('closed'), 'action'],
    ['reopened', 'pull_request', pullRequestPayload('reopened'), 'action'],
    ['an issues event', 'issues', pullRequestPayload('opened'), 'event'],
    ['a delivery without the event header', null, pullRequestPayload('opened'), 'event'],
    ['an App-less webhook', 'pull_request', { ...pullRequestPayload('opened'), installation: null }, 'no_installation'],
    ['an invalid payload', 'pull_request', { ...pullRequestPayload('opened'), repository: 'x' }, 'invalid_payload'],
    ['a JSON array', 'pull_request', [1, 2], 'invalid_payload'],
  ])('acknowledges %s with 202 ignored and schedules nothing', async (_name, event, payload, reason) => {
    const res = await call(signedRequest(JSON.stringify(payload), event));

    expect(res.status).toBe(202);
    expect(res.body).toEqual({ status: 'ignored', reason });
    expect(after).not.toHaveBeenCalled();
    expect(handleAppReview).not.toHaveBeenCalled();
    expect(logs).toContain(`GitHub webhook ignored (delivery 72d3162e-cc78-11e3-81ab-4c9367dc0958): ${reason}`);
  });

  it('logs a fixed line when the deferred review breaks its never-reject contract', async () => {
    vi.mocked(handleAppReview).mockRejectedValueOnce(new Error(`boom ${WEBHOOK_SECRET}`));
    await call(signedRequest(JSON.stringify(pullRequestPayload('opened'))));

    await expect(Promise.resolve(deferred.tasks[0]())).resolves.toBeUndefined();

    expect(logs).toContain('GitHub App review failed: internal_error');
    expect(logs.join('\n')).not.toContain(WEBHOOK_SECRET);
  });
});

describe('POST /api/github/webhook ping', () => {
  it('answers a signed ping with 200 and schedules nothing', async () => {
    const res = await call(signedRequest(JSON.stringify(PING_PAYLOAD), 'ping'));

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(after).not.toHaveBeenCalled();
    expect(logs).toContain('GitHub webhook ping (delivery 72d3162e-cc78-11e3-81ab-4c9367dc0958).');
  });

  it('verifies the raw bytes: a body with a UTF-8 BOM signed as sent is accepted', async () => {
    const json = new TextEncoder().encode(JSON.stringify(PING_PAYLOAD));
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...json]);

    const res = await call(signedRequest(bytes, 'ping'));

    expect(res.status).toBe(200);
    const [secret, raw] = vi.mocked(verifyWebhookSignature).mock.calls[0];
    expect(secret).toBe(WEBHOOK_SECRET);
    expect(raw).toBeInstanceOf(Uint8Array);
    expect(Array.from(raw as Uint8Array)).toEqual(Array.from(bytes));
  });
});

describe('POST /api/github/webhook signature', () => {
  const body = JSON.stringify(pullRequestPayload('opened'));

  it.each([
    ['missing', null],
    ['empty', ''],
    ['sha1 instead of sha256', `sha1=${createHmac('sha1', WEBHOOK_SECRET).update(body).digest('hex')}`],
    ['without the prefix', createHmac('sha256', WEBHOOK_SECRET).update(body).digest('hex')],
    ['truncated', sign(WEBHOOK_SECRET, body).slice(0, -2)],
    ['made with another secret', sign(OTHER_SECRET, body)],
    ['for another body (tampered payload)', sign(WEBHOOK_SECRET, `${body} `)],
  ])('answers 401 for a signature that is %s, without parsing the body', async (_name, signature) => {
    const parse = vi.spyOn(JSON, 'parse');
    const res = await POST(webhookRequest({ body, signature }));
    const calls = parse.mock.calls.length;
    parse.mockRestore();

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Invalid signature.' });
    expect(calls).toBe(0);
    expect(parseWebhookEvent).not.toHaveBeenCalled();
    expect(after).not.toHaveBeenCalled();
    expect(logs).toContain('GitHub webhook refused (delivery 72d3162e-cc78-11e3-81ab-4c9367dc0958): invalid_signature');
  });

  it('answers 401, not 400, for invalid JSON with a bad signature', async () => {
    const res = await call(webhookRequest({ body: '{not json', signature: sign(OTHER_SECRET, '{not json') }));

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Invalid signature.' });
  });

  it('answers 400 for invalid JSON with a valid signature', async () => {
    const res = await call(signedRequest('{not json'));

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Request body must be valid JSON.' });
    expect(parseWebhookEvent).not.toHaveBeenCalled();
    expect(logs).toContain('GitHub webhook refused (delivery 72d3162e-cc78-11e3-81ab-4c9367dc0958): invalid_json');
  });

  it('answers 400 for a validly signed body that is not UTF-8, and for an empty body', async () => {
    let res = await call(signedRequest(new Uint8Array([0x7b, 0xff, 0xfe, 0x7d])));
    expect(res.status).toBe(400);

    res = await call(signedRequest(''));
    expect(res.status).toBe(400);
    expect(parseWebhookEvent).not.toHaveBeenCalled();
  });
});

describe('POST /api/github/webhook size cap', () => {
  it('answers 413 for an oversize Content-Length before reading configuration or the body', async () => {
    // An invalid configuration would answer 500: the length check comes first.
    vi.stubEnv('DEMO_SIGNING_SECRET', 'too-short');
    const res = await call(
      webhookRequest({
        body: '{}',
        signature: sign(WEBHOOK_SECRET, '{}'),
        headers: { 'content-length': String(MAX_WEBHOOK_BODY_BYTES + 1) },
      })
    );

    expect(res.status).toBe(413);
    expect(res.body).toEqual({ error: 'Request body is too large.' });
    expect(verifyWebhookSignature).not.toHaveBeenCalled();
    expect(logs).toContain('GitHub webhook refused (delivery 72d3162e-cc78-11e3-81ab-4c9367dc0958): body_too_large');
  });

  it('answers 413 for an oversize streamed body without a Content-Length, and stops reading', async () => {
    let pulled = 0;
    const source = streamOf(4 * MAX_WEBHOOK_BODY_BYTES);
    const reader = source.getReader();
    const counted = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        pulled += value.byteLength;
        controller.enqueue(value);
      },
    });

    const res = await call(webhookRequest({ body: counted, signature: sign(WEBHOOK_SECRET, '') }));

    expect(res.status).toBe(413);
    expect(verifyWebhookSignature).not.toHaveBeenCalled();
    expect(pulled).toBeLessThan(2 * MAX_WEBHOOK_BODY_BYTES);
  });

  it('answers 413 when the body is larger than a false, small Content-Length', async () => {
    const big = 'x'.repeat(MAX_WEBHOOK_BODY_BYTES + 1);
    const headers = { 'content-length': '2' };
    const res = await call(webhookRequest({ body: big, signature: sign(WEBHOOK_SECRET, big), headers }));

    expect(res.status).toBe(413);
    expect(verifyWebhookSignature).not.toHaveBeenCalled();
  });

  it('accepts a signed body of exactly MAX_WEBHOOK_BODY_BYTES', async () => {
    const shell = JSON.stringify({ ...PING_PAYLOAD, padding: '' });
    const body = JSON.stringify({ ...PING_PAYLOAD, padding: ' '.repeat(MAX_WEBHOOK_BODY_BYTES - shell.length) });
    expect(new TextEncoder().encode(body).byteLength).toBe(MAX_WEBHOOK_BODY_BYTES);

    const res = await call(signedRequest(body, 'ping', { 'content-length': String(MAX_WEBHOOK_BODY_BYTES) }));

    expect(res.status).toBe(200);
  });
});

describe('POST /api/github/webhook configuration', () => {
  it('answers 503 without variable names when the App is not configured, and logs only the names', async () => {
    for (const name of ['GITHUB_APP_ID', 'GITHUB_APP_PRIVATE_KEY', 'GITHUB_APP_WEBHOOK_SECRET']) {
      vi.stubEnv(name, undefined);
    }
    const body = JSON.stringify(pullRequestPayload('opened'));

    const res = await call(webhookRequest({ body, signature: sign(WEBHOOK_SECRET, body) }));

    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: 'The GitHub App is not configured.' });
    expect(res.text).not.toMatch(/GITHUB_APP|missing/i);
    expect(verifyWebhookSignature).not.toHaveBeenCalled();
    expect(after).not.toHaveBeenCalled();
    expect(logs).toContain(
      'GitHub webhook refused (delivery 72d3162e-cc78-11e3-81ab-4c9367dc0958): not_configured ' +
        '(missing GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY, GITHUB_APP_WEBHOOK_SECRET)'
    );
  });

  it('answers 503 for a partial App configuration without logging the values that are set', async () => {
    vi.stubEnv('GITHUB_APP_ID', undefined);
    vi.stubEnv('GITHUB_APP_PRIVATE_KEY', 'not a pem key');
    const body = JSON.stringify(pullRequestPayload('opened'));

    const res = await call(webhookRequest({ body, signature: sign(WEBHOOK_SECRET, body) }));

    expect(res.status).toBe(503);
    expect(res.text).not.toContain('GITHUB_APP');
    expect(logs).toContain(
      'GitHub webhook refused (delivery 72d3162e-cc78-11e3-81ab-4c9367dc0958): not_configured ' +
        '(missing GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY)'
    );
    expect(logs.join('\n')).not.toContain(WEBHOOK_SECRET);
    expect(logs.join('\n')).not.toContain('not a pem key');
  });

  it('answers 500 with a generic message on a configuration error', async () => {
    const shortSecret = 'short-webhook-route-signing';
    vi.stubEnv('DEMO_SIGNING_SECRET', shortSecret);
    const body = JSON.stringify(pullRequestPayload('opened'));

    const res = await call(webhookRequest({ body, signature: sign(WEBHOOK_SECRET, body) }));

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Service configuration error. Please contact support.' });
    expect(res.text).not.toContain('DEMO_SIGNING_SECRET');
    expect(verifyWebhookSignature).not.toHaveBeenCalled();
    expect(logs.join('\n')).not.toContain(shortSecret);
  });
});

describe('POST /api/github/webhook logs and responses', () => {
  it('logs a well-formed delivery id and omits any other', async () => {
    const body = JSON.stringify(PING_PAYLOAD);
    // (Header values cannot hold a newline: the Fetch API rejects them before the route runs.)
    const bad = ['bad id with spaces', 'x'.repeat(65), 'id;forged=line', '<script>', '../../etc'];
    for (const id of bad) await call(signedRequest(body, 'ping', { 'x-github-delivery': id }));
    await call(signedRequest(body, 'ping', { 'x-github-delivery': 'abc-123' }));

    expect(logs).toEqual([...bad.map(() => 'GitHub webhook ping.'), 'GitHub webhook ping (delivery abc-123).']);
  });

  it('never puts a secret, the private key, a signature or payload text in a response or a log', async () => {
    responseTexts.length = 0;
    const opened = JSON.stringify(pullRequestPayload('opened'));
    const closed = JSON.stringify(pullRequestPayload('closed'));
    const signatures = [sign(WEBHOOK_SECRET, opened), sign(WEBHOOK_SECRET, closed), sign(OTHER_SECRET, opened)];

    await call(signedRequest(opened));
    await deferred.tasks[0]();
    await call(signedRequest(closed));
    await call(signedRequest(JSON.stringify(PING_PAYLOAD), 'ping'));
    await call(webhookRequest({ body: opened, signature: signatures[2] }));
    await call(signedRequest('{"title": "Route test title that must never be logged or returned"'));
    await call(webhookRequest({ body: opened, headers: { 'content-length': String(MAX_WEBHOOK_BODY_BYTES * 2) } }));
    vi.stubEnv('GITHUB_APP_PRIVATE_KEY', undefined);
    await call(signedRequest(opened));

    const output = [...responseTexts, ...logs].join('\n');
    expect(responseTexts).toHaveLength(7);
    expect(logs.length).toBeGreaterThanOrEqual(7);
    for (const value of [WEBHOOK_SECRET, OTHER_SECRET, PRIVATE_KEY, ...KEY_LINES, ...signatures, PR_TITLE]) {
      expect(output).not.toContain(value);
    }
    for (const signature of signatures) expect(output).not.toContain(signature.slice('sha256='.length, 30));
    expect(output).not.toContain('PR body text');
  });
});
