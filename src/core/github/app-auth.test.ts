import { createVerify, generateKeyPairSync } from "node:crypto";
import { inspect } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";

import { InputError, SourceError } from "../errors";
import tokenJson from "./__fixtures__/app-installation-token.json";
import {
  APP_CREDENTIALS_REJECTED_MESSAGE,
  APP_ID_INVALID_MESSAGE,
  APP_JWT_BACKDATE_SECONDS,
  APP_JWT_LIFETIME_SECONDS,
  APP_NOT_INSTALLED_MESSAGE,
  APP_PRIVATE_KEY_INVALID_MESSAGE,
  APP_RATE_LIMIT_MESSAGE,
  APP_TOKEN_REQUEST_INVALID_MESSAGE,
  APP_TOKEN_RESPONSE_INVALID_MESSAGE,
  APP_TOKEN_TIMEOUT_MESSAGE,
  createAppJwt,
  createInstallationTokenProvider,
  INSTALLATION_TOKEN_PERMISSIONS,
  INSTALLATION_TOKEN_REFRESH_MARGIN_MS,
  INSTALLATION_TOKEN_TIMEOUT_MS,
  normalisePrivateKey,
} from "./app-auth";
import { createFixtureFetch, type GitHubFixture } from "./fixtures";

const TOKEN_FIXTURE = tokenJson as GitHubFixture;
const FIXTURE_TOKEN = "fixture-installation-token";
const INSTALLATION_ID = 12345;
const REPOSITORY = "codereview-ai";
const TOKEN_PATH = `/app/installations/${INSTALLATION_ID}/access_tokens`;
const APP_ID = "424242";
/** 12:00 UTC; the fixture token expires at 13:00, so it is cached until 12:55. */
const NOW = Date.parse("2026-12-23T12:00:00Z");
const NOW_SECONDS = NOW / 1000;
const REFRESH_AT = Date.parse("2026-12-23T13:00:00Z") - INSTALLATION_TOKEN_REFRESH_MARGIN_MS;

// One throwaway RSA key pair per test file, generated at runtime (never committed), in both PEM encodings.
const RSA_PKCS1 = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const PRIVATE_KEY_PKCS1 = RSA_PKCS1.privateKey;
const PUBLIC_KEY = RSA_PKCS1.publicKey;
const RSA_PKCS8 = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

/** The base64 body lines of a PEM (the key material that must never appear in errors). */
function keyMaterialLines(pem: string): string[] {
  return pem
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("-----"));
}

interface DecodedJwt {
  header: unknown;
  claims: unknown;
  segments: string[];
}

function decodeJwt(jwt: string): DecodedJwt {
  const segments = jwt.split(".");
  const json = (segment: string): unknown => JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  return { header: json(segments[0]), claims: json(segments[1]), segments };
}

function verifiesWith(jwt: string, publicKey: string): boolean {
  const [header, claims, signature] = jwt.split(".");
  return createVerify("RSA-SHA256")
    .update(`${header}.${claims}`)
    .verify(publicKey, Buffer.from(signature, "base64url"));
}

interface CapturedRequest {
  method: string;
  url: string;
  authorization: string | null;
  body: unknown;
}

/** Wraps a fetch so every request's method, URL, `authorization` header and JSON body are recorded. */
function capturing(inner: typeof fetch): { fetch: typeof fetch; requests: CapturedRequest[] } {
  const requests: CapturedRequest[] = [];
  const wrapped = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    requests.push({
      method: (init?.method ?? "GET").toUpperCase(),
      url: input instanceof Request ? input.url : String(input),
      authorization: headers.get("authorization"),
      body: typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : null,
    });
    return inner(input, init);
  };
  return { fetch: wrapped as typeof fetch, requests };
}

/** A one-entry fixture answering the token endpoint with `status` and a JSON `body`. */
function tokenEndpointFixture(status: number, body: unknown, headers: Record<string, string> = {}): GitHubFixture {
  return {
    recordedAt: "2026-12-23T00:00:00.000Z",
    description: "Test-only response for the installation token endpoint (hand-written, not recorded).",
    entries: [
      {
        method: "POST",
        path: TOKEN_PATH,
        status,
        headers: { "content-type": "application/json; charset=utf-8", ...headers },
        body,
      },
    ],
  };
}

/** Serves the i-th request with the i-th fetch (the last one repeats). */
function sequence(fetches: (typeof fetch)[]): typeof fetch {
  let calls = 0;
  const sequenced = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const next = fetches[Math.min(calls, fetches.length - 1)];
    calls += 1;
    return next(input, init);
  };
  return sequenced as typeof fetch;
}

function provider(fetchImpl: typeof fetch, overrides: { now?: () => number; privateKey?: string } = {}) {
  return createInstallationTokenProvider({
    appId: APP_ID,
    privateKey: overrides.privateKey ?? PRIVATE_KEY_PKCS1,
    fetch: fetchImpl,
    now: overrides.now ?? (() => NOW),
  });
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected the promise to reject");
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("normalisePrivateKey", () => {
  it("turns literal \\n sequences into newlines and trims", () => {
    expect(normalisePrivateKey("  -----BEGIN X-----\\nabc\\ndef\\n-----END X-----\\n  ")).toBe(
      "-----BEGIN X-----\nabc\ndef\n-----END X-----",
    );
    expect(normalisePrivateKey("a\nb")).toBe("a\nb");
  });
});

describe("createAppJwt", () => {
  it("signs an RS256 JWT with the exact header and claims under a fixed clock", () => {
    const jwt = createAppJwt({ appId: APP_ID, privateKey: PRIVATE_KEY_PKCS1, now: () => NOW });
    const decoded = decodeJwt(jwt);

    expect(decoded.segments).toHaveLength(3);
    for (const segment of decoded.segments) expect(segment).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decoded.header).toStrictEqual({ alg: "RS256", typ: "JWT" });
    expect(decoded.claims).toStrictEqual({ iat: NOW_SECONDS - 60, exp: NOW_SECONDS + 540, iss: APP_ID });
    expect(verifiesWith(jwt, PUBLIC_KEY)).toBe(true);
    // GitHub's rules: iat backdated, exp at most 10 minutes after iat.
    expect(APP_JWT_BACKDATE_SECONDS + APP_JWT_LIFETIME_SECONDS).toBeLessThanOrEqual(600);
  });

  it("does not verify with another key", () => {
    const jwt = createAppJwt({ appId: APP_ID, privateKey: PRIVATE_KEY_PKCS1, now: () => NOW });
    expect(verifiesWith(jwt, RSA_PKCS8.publicKey)).toBe(false);
  });

  it("floors a clock with milliseconds and keeps a numeric app id as a number", () => {
    const jwt = createAppJwt({ appId: 42, privateKey: PRIVATE_KEY_PKCS1, now: () => NOW + 999 });
    expect(decodeJwt(jwt).claims).toStrictEqual({ iat: NOW_SECONDS - 60, exp: NOW_SECONDS + 540, iss: 42 });
  });

  it("defaults the clock to Date.now", () => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    const jwt = createAppJwt({ appId: APP_ID, privateKey: PRIVATE_KEY_PKCS1 });
    expect(decodeJwt(jwt).claims).toMatchObject({ iat: NOW_SECONDS - 60, exp: NOW_SECONDS + 540 });
  });

  it("accepts a PKCS#8 RSA key", () => {
    const jwt = createAppJwt({ appId: APP_ID, privateKey: RSA_PKCS8.privateKey, now: () => NOW });
    expect(verifiesWith(jwt, RSA_PKCS8.publicKey)).toBe(true);
  });

  it("accepts an escaped one-line key with surrounding whitespace", () => {
    const escaped = `\n  ${PRIVATE_KEY_PKCS1.trim().replaceAll("\n", "\\n")}  \n`;
    expect(escaped).not.toContain("\n-----END");
    const jwt = createAppJwt({ appId: APP_ID, privateKey: escaped, now: () => NOW });
    expect(verifiesWith(jwt, PUBLIC_KEY)).toBe(true);
  });

  const garbagePem = [
    "-----BEGIN RSA PRIVATE KEY-----",
    ["Z2FyYmFnZS1rZXk", "tbWF0ZXJpYWwtc2VjcmV0"].join(""),
    "-----END RSA PRIVATE KEY-----",
  ].join("\n");
  const ecKey = generateKeyPairSync("ec", {
    namedCurve: "P-256",
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const passphrase = ["pass", "phrase", "Pp4".repeat(4)].join("-");
  const encryptedKey = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem", cipher: "aes-256-cbc", passphrase },
    publicKeyEncoding: { type: "spki", format: "pem" },
  }).privateKey;

  it.each([
    ["garbage inside PEM markers", garbagePem],
    ["text that is not a PEM", "not-a-key-Qx81secretish"],
    ["an empty string", ""],
    ["a public key", PUBLIC_KEY],
    ["an EC (non-RSA) private key", ecKey.privateKey],
    ["an encrypted key without its passphrase", encryptedKey],
  ])("rejects %s with the fixed auth error and no key text", (_label, badKey) => {
    let error: unknown;
    try {
      createAppJwt({ appId: APP_ID, privateKey: badKey, now: () => NOW });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(SourceError);
    const sourceError = error as SourceError;
    expect(sourceError.kind).toBe("auth");
    expect(sourceError.code).toBe("source_auth");
    expect(sourceError.message).toBe(APP_PRIVATE_KEY_INVALID_MESSAGE);
    expect(sourceError.cause).toBeUndefined();
    expect(String(error)).toBe(`SourceError: ${APP_PRIVATE_KEY_INVALID_MESSAGE}`);
    const rendered = inspect(error, { depth: Infinity });
    for (const line of keyMaterialLines(badKey)) {
      expect(sourceError.message).not.toContain(line);
      expect(String(error)).not.toContain(line);
      expect(rendered).not.toContain(line);
    }
  });

  it.each([[""], ["   "], [0], [-1], [1.5]])("rejects the app id %j", (appId) => {
    expect(() => createAppJwt({ appId, privateKey: PRIVATE_KEY_PKCS1, now: () => NOW })).toThrow(
      APP_ID_INVALID_MESSAGE,
    );
  });
});

describe("createInstallationTokenProvider", () => {
  it("requests a repository-scoped token with the App JWT and returns it", async () => {
    const { fetch, requests } = capturing(createFixtureFetch(TOKEN_FIXTURE));
    await expect(provider(fetch).getToken(INSTALLATION_ID, { repository: REPOSITORY })).resolves.toBe(FIXTURE_TOKEN);

    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request.method).toBe("POST");
    expect(request.url).toBe(`https://api.github.com${TOKEN_PATH}`);
    expect(request.body).toStrictEqual({
      repositories: [REPOSITORY],
      permissions: { contents: "read", pull_requests: "write", metadata: "read" },
    });
    expect(INSTALLATION_TOKEN_PERMISSIONS).toStrictEqual({
      contents: "read",
      pull_requests: "write",
      metadata: "read",
    });

    expect(request.authorization).toMatch(/^bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    const jwt = (request.authorization ?? "").slice("bearer ".length);
    expect(verifiesWith(jwt, PUBLIC_KEY)).toBe(true);
    expect(jwt).toBe(createAppJwt({ appId: APP_ID, privateKey: PRIVATE_KEY_PKCS1, now: () => NOW }));
    expect(decodeJwt(jwt).claims).toStrictEqual({ iat: NOW_SECONDS - 60, exp: NOW_SECONDS + 540, iss: APP_ID });
  });

  it("works with an escaped PKCS#8 key", async () => {
    const escaped = RSA_PKCS8.privateKey.replaceAll("\n", "\\n");
    const { fetch, requests } = capturing(createFixtureFetch(TOKEN_FIXTURE));
    await expect(
      provider(fetch, { privateKey: escaped }).getToken(INSTALLATION_ID, { repository: REPOSITORY }),
    ).resolves.toBe(FIXTURE_TOKEN);
    const jwt = (requests[0].authorization ?? "").slice("bearer ".length);
    expect(verifiesWith(jwt, RSA_PKCS8.publicKey)).toBe(true);
  });

  it("serves the cached token until 5 minutes before expires_at, then requests a new one", async () => {
    let clock = NOW;
    const second = tokenEndpointFixture(201, {
      token: "fixture-installation-token-2",
      expires_at: "2026-12-23T14:00:00Z",
    });
    const { fetch, requests } = capturing(sequence([createFixtureFetch(TOKEN_FIXTURE), createFixtureFetch(second)]));
    const tokens = provider(fetch, { now: () => clock });

    await expect(tokens.getToken(INSTALLATION_ID, { repository: REPOSITORY })).resolves.toBe(FIXTURE_TOKEN);
    clock = REFRESH_AT - 1;
    await expect(tokens.getToken(INSTALLATION_ID, { repository: REPOSITORY })).resolves.toBe(FIXTURE_TOKEN);
    // Repository names are case-insensitive, so the same cache entry answers.
    await expect(tokens.getToken(INSTALLATION_ID, { repository: "CodeReview-AI" })).resolves.toBe(FIXTURE_TOKEN);
    expect(requests).toHaveLength(1);

    clock = REFRESH_AT;
    await expect(tokens.getToken(INSTALLATION_ID, { repository: REPOSITORY })).resolves.toBe(
      "fixture-installation-token-2",
    );
    expect(requests).toHaveLength(2);
    // A fresh JWT is signed for each request.
    const jwt = (requests[1].authorization ?? "").slice("bearer ".length);
    expect(decodeJwt(jwt).claims).toMatchObject({ iat: REFRESH_AT / 1000 - 60 });
    await expect(tokens.getToken(INSTALLATION_ID, { repository: REPOSITORY })).resolves.toBe(
      "fixture-installation-token-2",
    );
    expect(requests).toHaveLength(2);
  });

  it("caches per installation and repository", async () => {
    const { fetch, requests } = capturing(createFixtureFetch(TOKEN_FIXTURE));
    const tokens = provider(fetch);
    await tokens.getToken(INSTALLATION_ID, { repository: REPOSITORY });
    await tokens.getToken(INSTALLATION_ID, { repository: "other-repo" });
    await tokens.getToken(INSTALLATION_ID, { repository: "other-repo" });
    expect(requests.map((request) => request.body)).toStrictEqual([
      { repositories: [REPOSITORY], permissions: INSTALLATION_TOKEN_PERMISSIONS },
      { repositories: ["other-repo"], permissions: INSTALLATION_TOKEN_PERMISSIONS },
    ]);
  });

  it("does not cache a token that is already within the refresh margin", async () => {
    const shortLived = tokenEndpointFixture(201, { token: FIXTURE_TOKEN, expires_at: "2026-12-23T12:04:00Z" });
    const { fetch, requests } = capturing(createFixtureFetch(shortLived));
    const tokens = provider(fetch);
    await expect(tokens.getToken(INSTALLATION_ID, { repository: REPOSITORY })).resolves.toBe(FIXTURE_TOKEN);
    await expect(tokens.getToken(INSTALLATION_ID, { repository: REPOSITORY })).resolves.toBe(FIXTURE_TOKEN);
    expect(requests).toHaveLength(2);
  });

  it("shares one request between concurrent calls", async () => {
    const { fetch, requests } = capturing(createFixtureFetch(TOKEN_FIXTURE));
    const tokens = provider(fetch);
    const results = await Promise.all([
      tokens.getToken(INSTALLATION_ID, { repository: REPOSITORY }),
      tokens.getToken(INSTALLATION_ID, { repository: REPOSITORY }),
      tokens.getToken(INSTALLATION_ID, { repository: REPOSITORY }),
    ]);
    expect(results).toStrictEqual([FIXTURE_TOKEN, FIXTURE_TOKEN, FIXTURE_TOKEN]);
    expect(requests).toHaveLength(1);
  });

  it("lets one caller abort its wait while the shared request completes for the others", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const inner = createFixtureFetch(TOKEN_FIXTURE);
    const gated = (async (input: string | URL | Request, init?: RequestInit) => {
      await gate;
      return inner(input, init);
    }) as typeof fetch;
    const { fetch, requests } = capturing(gated);
    const tokens = provider(fetch);

    const controller = new AbortController();
    const aborted = rejection(tokens.getToken(INSTALLATION_ID, { repository: REPOSITORY, signal: controller.signal }));
    const waiting = tokens.getToken(INSTALLATION_ID, { repository: REPOSITORY });
    const reason = new Error("caller gave up");
    controller.abort(reason);
    await expect(aborted).resolves.toBe(reason);

    release();
    await expect(waiting).resolves.toBe(FIXTURE_TOKEN);
    await expect(tokens.getToken(INSTALLATION_ID, { repository: REPOSITORY })).resolves.toBe(FIXTURE_TOKEN);
    expect(requests).toHaveLength(1);
  });

  it("rejects with the reason of an already-aborted signal without a request", async () => {
    const { fetch, requests } = capturing(createFixtureFetch(TOKEN_FIXTURE));
    const reason = new Error("already aborted");
    const signal = AbortSignal.abort(reason);
    const error = await rejection(provider(fetch).getToken(INSTALLATION_ID, { repository: REPOSITORY, signal }));
    expect(error).toBe(reason);
    expect(requests).toHaveLength(0);
  });

  it("fails a request that does not answer within the timeout as unavailable, then retries", async () => {
    vi.useFakeTimers();
    const hanging = ((_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      })) as typeof fetch;
    const { fetch, requests } = capturing(sequence([hanging, createFixtureFetch(TOKEN_FIXTURE)]));
    const tokens = provider(fetch);

    const failed = rejection(tokens.getToken(INSTALLATION_ID, { repository: REPOSITORY }));
    await vi.advanceTimersByTimeAsync(INSTALLATION_TOKEN_TIMEOUT_MS - 1);
    expect(requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    const error = await failed;
    expect(error).toBeInstanceOf(SourceError);
    expect(error).toMatchObject({ kind: "unavailable", message: APP_TOKEN_TIMEOUT_MESSAGE, retryable: true });

    // Failures are not cached: the next call requests again.
    await expect(tokens.getToken(INSTALLATION_ID, { repository: REPOSITORY })).resolves.toBe(FIXTURE_TOKEN);
    expect(requests).toHaveLength(2);
  });

  it.each([
    [401, { message: "A JSON web token could not be decoded" }, {}, "auth", APP_CREDENTIALS_REJECTED_MESSAGE, false],
    [404, { message: "Not Found" }, {}, "not_found", APP_NOT_INSTALLED_MESSAGE, false],
    [
      422,
      { message: "There is at least one repository that does not exist or is not accessible to the installation" },
      {},
      "not_found",
      APP_NOT_INSTALLED_MESSAGE,
      false,
    ],
    [403, { message: "This installation has been suspended" }, {}, "auth", APP_CREDENTIALS_REJECTED_MESSAGE, false],
    [
      403,
      { message: "API rate limit exceeded" },
      { "x-ratelimit-remaining": "0" },
      "rate_limit",
      APP_RATE_LIMIT_MESSAGE,
      true,
    ],
    [
      500,
      { message: "Server Error" },
      {},
      "unavailable",
      "The code source is temporarily unavailable. Please try again shortly.",
      true,
    ],
  ])("maps a %i response to a fixed error", async (status, body, headers, kind, message, retryable) => {
    const { fetch, requests } = capturing(createFixtureFetch(tokenEndpointFixture(status, body, headers)));
    const tokens = provider(fetch);
    const error = await rejection(tokens.getToken(INSTALLATION_ID, { repository: REPOSITORY }));

    expect(error).toBeInstanceOf(SourceError);
    expect(error).toMatchObject({ kind, message, status, retryable });
    const jwt = (requests[0].authorization ?? "").slice("bearer ".length);
    expect(jwt.split(".")).toHaveLength(3);
    const rendered = inspect(error, { depth: Infinity });
    // GitHub's response text is never echoed in the message; the JWT and key never appear anywhere.
    expect((error as Error).message).not.toContain(body.message);
    expect(String(error)).toBe(`SourceError: ${message}`);
    expect(rendered).not.toContain(jwt);
    expect(rendered).not.toContain(jwt.split(".")[2]);
    for (const line of keyMaterialLines(PRIVATE_KEY_PKCS1)) expect(rendered).not.toContain(line);

    // Failures are not cached.
    await rejection(tokens.getToken(INSTALLATION_ID, { repository: REPOSITORY }));
    expect(requests).toHaveLength(2);
  });

  it("maps a network failure to unavailable", async () => {
    const failing = (() => Promise.reject(new TypeError("fetch failed"))) as typeof fetch;
    const error = await rejection(provider(failing).getToken(INSTALLATION_ID, { repository: REPOSITORY }));
    expect(error).toBeInstanceOf(SourceError);
    expect(error).toMatchObject({ kind: "unavailable", message: "Could not reach GitHub. Please try again shortly." });
  });

  it.each([
    ["without a token", { expires_at: "2026-12-23T13:00:00Z" }],
    ["with an empty token", { token: "", expires_at: "2026-12-23T13:00:00Z" }],
    ["with a token containing whitespace", { token: "fixture installation token", expires_at: "2026-12-23T13:00:00Z" }],
    ["without expires_at", { token: FIXTURE_TOKEN }],
    ["with a non-ISO expires_at", { token: FIXTURE_TOKEN, expires_at: "in an hour" }],
    ["that is not an object", "fixture-installation-token"],
  ])("rejects a response %s without echoing it", async (_label, body) => {
    const fetch = createFixtureFetch(tokenEndpointFixture(201, body));
    const error = await rejection(provider(fetch).getToken(INSTALLATION_ID, { repository: REPOSITORY }));
    expect(error).toBeInstanceOf(SourceError);
    expect(error).toMatchObject({ kind: "unavailable", message: APP_TOKEN_RESPONSE_INVALID_MESSAGE, retryable: false });
    expect((error as Error).cause).toBeUndefined();
    expect(inspect(error, { depth: Infinity })).not.toContain(FIXTURE_TOKEN);
  });

  it("fails on an unusable key without a request, and construction never throws", async () => {
    const { fetch, requests } = capturing(createFixtureFetch(TOKEN_FIXTURE));
    const tokens = provider(fetch, { privateKey: "not-a-key" });
    const error = await rejection(tokens.getToken(INSTALLATION_ID, { repository: REPOSITORY }));
    expect(error).toBeInstanceOf(SourceError);
    expect(error).toMatchObject({ kind: "auth", message: APP_PRIVATE_KEY_INVALID_MESSAGE });
    expect(requests).toHaveLength(0);
  });

  it.each([
    [0, REPOSITORY],
    [-1, REPOSITORY],
    [1.5, REPOSITORY],
    [Number.NaN, REPOSITORY],
    [INSTALLATION_ID, "lawry98/codereview-ai"],
    [INSTALLATION_ID, ""],
    [INSTALLATION_ID, ".."],
    [INSTALLATION_ID, "repo name"],
  ])("rejects installation %s with repository %j as input without a request", async (installationId, repository) => {
    const { fetch, requests } = capturing(createFixtureFetch(TOKEN_FIXTURE));
    const error = await rejection(provider(fetch).getToken(installationId, { repository }));
    expect(error).toBeInstanceOf(InputError);
    expect((error as Error).message).toBe(APP_TOKEN_REQUEST_INVALID_MESSAGE);
    expect(requests).toHaveLength(0);
  });

  it("never logs", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {}),
    );
    await provider(createFixtureFetch(TOKEN_FIXTURE)).getToken(INSTALLATION_ID, { repository: REPOSITORY });
    await rejection(
      provider(createFixtureFetch(tokenEndpointFixture(401, { message: "Bad credentials" }))).getToken(
        INSTALLATION_ID,
        { repository: REPOSITORY },
      ),
    );
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it("uses the hand-written fixture marked as not recorded", () => {
    expect(TOKEN_FIXTURE.description).toContain("hand-written from the GitHub REST docs response shape; not recorded");
    expect(TOKEN_FIXTURE.entries).toHaveLength(1);
    expect(TOKEN_FIXTURE.entries[0]).toMatchObject({ method: "POST", path: TOKEN_PATH, status: 201 });
  });
});
