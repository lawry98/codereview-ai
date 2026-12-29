import { inspect } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";

import { SourceError, toErrorInfo } from "../errors";
import { createGitHubClient, GITHUB_API_BASE_URL, GITHUB_USER_AGENT, notFoundError, toSourceError } from "./client";

const TOKEN = "ghp_TEST_TOKEN_never_leak_5f3a9c";

interface Captured {
  url: string;
  headers: Record<string, string>;
  signal: AbortSignal | null;
}

/**
 * A fake fetch that records each request and answers with `respond()`. A plain function, not `vi.fn()`: a mock
 * would keep the raw request headers in its call log, which `inspect` would then find through the error's cause.
 */
function fakeFetch(respond: () => Response | Promise<Response> = () => json(200, { id: 1 })) {
  const calls: Captured[] = [];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, name) => {
      headers[name] = value;
    });
    calls.push({ url: String(input), headers, signal: init?.signal ?? null });
    return respond();
  };
  return { fetch: fetchImpl as typeof fetch, calls };
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

/** Runs one request through a real Octokit client and returns what it threw. */
async function failure(
  respond: () => Response | Promise<Response>,
  { token = TOKEN as string | null, signal }: { token?: string | null; signal?: AbortSignal } = {},
): Promise<unknown> {
  const client = createGitHubClient({ token, fetch: fakeFetch(respond).fetch });
  try {
    await client.repos.get({ owner: "octo", repo: "hello", request: { signal } });
  } catch (error) {
    return error;
  }
  throw new Error("expected the request to fail");
}

function expectNoLeak(error: SourceError): void {
  expect(error.message).not.toContain(TOKEN);
  expect(error.message).not.toMatch(/https?:\/\//);
  expect(JSON.stringify(toErrorInfo(error))).not.toContain(TOKEN);
  // The cause is the Octokit error, whose request headers Octokit redacts.
  expect(inspect(error, { depth: Infinity })).not.toContain(TOKEN);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("createGitHubClient", () => {
  it("sends the token as authorization only when one is given, and the user agent always", async () => {
    const withToken = fakeFetch();
    await createGitHubClient({ token: TOKEN, fetch: withToken.fetch }).repos.get({ owner: "octo", repo: "hello" });
    expect(withToken.calls).toHaveLength(1);
    expect(withToken.calls[0].headers.authorization).toBe(`token ${TOKEN}`);
    expect(withToken.calls[0].headers["user-agent"]?.startsWith(`${GITHUB_USER_AGENT} `)).toBe(true);

    for (const token of [undefined, null, "", "   "]) {
      const anonymous = fakeFetch();
      await createGitHubClient({ token, fetch: anonymous.fetch }).repos.get({ owner: "octo", repo: "hello" });
      expect(anonymous.calls[0].headers.authorization).toBeUndefined();
      expect(anonymous.calls[0].headers["user-agent"]?.startsWith(`${GITHUB_USER_AGENT} `)).toBe(true);
    }
  });

  it("only ever calls https://api.github.com", async () => {
    const { fetch, calls } = fakeFetch();
    const client = createGitHubClient({ fetch });
    await client.repos.get({ owner: "octo", repo: "hello" });
    await client.pulls.get({ owner: "octo", repo: "hello", pull_number: 3 });
    expect(GITHUB_API_BASE_URL).toBe("https://api.github.com");
    expect(calls.map((call) => call.url)).toEqual([
      "https://api.github.com/repos/octo/hello",
      "https://api.github.com/repos/octo/hello/pulls/3",
    ]);
  });

  it("late-binds globalThis.fetch when no fetch is given", async () => {
    const client = createGitHubClient();
    const stub = fakeFetch();
    vi.stubGlobal("fetch", stub.fetch);
    const response = await client.repos.get({ owner: "octo", repo: "hello" });
    expect(response.data).toEqual({ id: 1 });
    expect(stub.calls).toHaveLength(1);
  });

  it("passes the request signal through to fetch", async () => {
    const { fetch, calls } = fakeFetch();
    const controller = new AbortController();
    await createGitHubClient({ fetch }).repos.get({
      owner: "octo",
      repo: "hello",
      request: { signal: controller.signal },
    });
    expect(calls[0].signal).toBe(controller.signal);
  });

  it("does not log, even for deprecated endpoints", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {}),
    );
    try {
      const { fetch } = fakeFetch(() => json(200, {}, { deprecation: "true", sunset: "soon" }));
      await createGitHubClient({ token: TOKEN, fetch }).repos.get({ owner: "octo", repo: "hello" });
      await failure(() => json(500, { message: "boom" }));
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});

describe("toSourceError", () => {
  it.each<[string, () => Response, { kind: string; status: number; retryable: boolean; message?: RegExp }]>([
    ["404", () => json(404, { message: "Not Found" }), { kind: "not_found", status: 404, retryable: false }],
    [
      "422 (unknown ref)",
      () => json(422, { message: "No commit found for SHA: nope" }),
      { kind: "not_found", status: 422, retryable: false },
    ],
    ["401", () => json(401, { message: "Bad credentials" }), { kind: "auth", status: 401, retryable: false }],
    [
      "403 + x-ratelimit-remaining: 0",
      () =>
        json(403, { message: "API rate limit exceeded" }, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1" }),
      { kind: "rate_limit", status: 403, retryable: true },
    ],
    [
      "403 + retry-after",
      () => json(403, { message: "Forbidden" }, { "retry-after": "60" }),
      { kind: "rate_limit", status: 403, retryable: true },
    ],
    [
      "403 secondary rate limit message",
      () => json(403, { message: "You have exceeded a secondary rate limit." }),
      { kind: "rate_limit", status: 403, retryable: true },
    ],
    [
      "403 without rate-limit signals",
      () => json(403, { message: "Resource not accessible" }),
      { kind: "auth", status: 403, retryable: false },
    ],
    ["429", () => json(429, { message: "Too many requests" }), { kind: "rate_limit", status: 429, retryable: true }],
    ["500", () => json(500, { message: "Server Error" }), { kind: "unavailable", status: 500, retryable: true }],
    [
      "502",
      () => new Response("<html>Bad gateway</html>", { status: 502 }),
      { kind: "unavailable", status: 502, retryable: true },
    ],
    ["400", () => json(400, { message: "Bad request" }), { kind: "unavailable", status: 400, retryable: false }],
  ])("maps %s", async (_label, respond, expected) => {
    const error = toSourceError(await failure(respond), { authenticated: true });
    expect(error).toBeInstanceOf(SourceError);
    expect(error.kind).toBe(expected.kind);
    expect(error.code).toBe(`source_${expected.kind}`);
    expect(error.status).toBe(expected.status);
    expect(error.retryable).toBe(expected.retryable);
    expectNoLeak(error);
  });

  it("maps a network error to unavailable", async () => {
    const thrown = await failure(() => {
      throw new TypeError("fetch failed", { cause: new Error(`connect ECONNREFUSED (token ${TOKEN})`) });
    });
    const error = toSourceError(thrown, { authenticated: true });
    expect(error.kind).toBe("unavailable");
    expect(error.retryable).toBe(true);
    expect(error.message).toBe("Could not reach GitHub. Please try again shortly.");
    expect(error.message).not.toContain("ECONNREFUSED");
    expect(JSON.stringify(toErrorInfo(error))).not.toContain(TOKEN);
  });

  it("maps a non-Octokit error to unavailable with a generic message", () => {
    const error = toSourceError(new Error(`something about ${TOKEN}`), { authenticated: true });
    expect(error.kind).toBe("unavailable");
    expect(error.message).not.toContain(TOKEN);
    expect(toSourceError("weird", { authenticated: false }).kind).toBe("unavailable");
  });

  it("tailors not_found, rate_limit and auth messages to whether a token was sent", async () => {
    const notFound = await failure(() => json(404, { message: "Not Found" }), { token: null });
    expect(toSourceError(notFound, { authenticated: false }).message).toMatch(
      /Private repositories need a GITHUB_TOKEN/,
    );
    expect(toSourceError(notFound, { authenticated: true }).message).toMatch(/GITHUB_TOKEN cannot access it/);

    const limited = await failure(() => json(403, {}, { "x-ratelimit-remaining": "0" }), { token: null });
    expect(toSourceError(limited, { authenticated: false }).message).toMatch(/set GITHUB_TOKEN/);
    expect(toSourceError(limited, { authenticated: true }).message).not.toMatch(/set GITHUB_TOKEN/);

    const forbidden = await failure(() => json(403, { message: "Forbidden" }), { token: null });
    expect(toSourceError(forbidden, { authenticated: false }).message).toMatch(/Set GITHUB_TOKEN/);
    expect(toSourceError(forbidden, { authenticated: true }).message).toMatch(/Check that GITHUB_TOKEN is valid/);
  });

  it("never includes the token, URL or response body in messages, even if GitHub echoes them", async () => {
    for (const status of [401, 403, 404, 422, 429, 500]) {
      const thrown = await failure(() =>
        json(status, { message: `echo ${TOKEN} https://api.github.com/repos/octo/hello`, secret: TOKEN }),
      );
      for (const authenticated of [true, false]) {
        const error = toSourceError(thrown, { authenticated });
        expect(error.message).not.toContain(TOKEN);
        expect(error.message).not.toContain("api.github.com");
        expect(error.message).not.toContain("echo");
        expect(JSON.stringify(toErrorInfo(error))).not.toContain(TOKEN);
      }
    }
  });

  it.each([true, false])("notFoundError looks exactly like a 404 (token sent: %s)", async (authenticated) => {
    const real = toSourceError(await failure(() => json(404, { message: "Not Found" })), { authenticated });
    const made = notFoundError({ authenticated });
    expect(toErrorInfo(made)).toEqual(toErrorInfo(real));
    expect([made.name, made.kind, made.status]).toEqual([real.name, real.kind, real.status]);
  });

  it("returns an existing SourceError unchanged", () => {
    const original = new SourceError("too_large");
    expect(toSourceError(original, { authenticated: false })).toBe(original);
  });

  it("rethrows abort errors unchanged", async () => {
    const controller = new AbortController();
    controller.abort();
    const thrown = await failure(() => Promise.reject(controller.signal.reason));
    expect((thrown as Error).name).toBe("AbortError");
    expect(() => toSourceError(thrown, { authenticated: true })).toThrow(thrown as Error);

    const timeout = new DOMException("The operation timed out.", "TimeoutError");
    expect(() => toSourceError(timeout, { authenticated: true })).toThrow(timeout);
  });

  it("rethrows the signal's custom abort reason that Octokit wrapped as a network error", async () => {
    const controller = new AbortController();
    const reason = new Error("deadline reached");
    controller.abort(reason);
    const thrown = await failure(() => Promise.reject(reason), { signal: controller.signal });
    expect((thrown as Error).name).toBe("HttpError");
    let rethrown: unknown;
    try {
      toSourceError(thrown, { authenticated: true, signal: controller.signal });
    } catch (error) {
      rethrown = error;
    }
    expect(rethrown).toBe(reason);
  });

  it("rethrows a TimeoutError that Octokit wrapped as a network error", async () => {
    const timeout = new DOMException("The operation timed out.", "TimeoutError");
    const thrown = await failure(() => Promise.reject(timeout));
    expect((thrown as Error).name).toBe("HttpError");
    let rethrown: unknown;
    try {
      toSourceError(thrown, { authenticated: true });
    } catch (error) {
      rethrown = error;
    }
    expect(rethrown).toBe(timeout);
  });
});
