/**
 * Recorded GitHub API responses and the fetch functions that record and replay them.
 *
 * Tests (and later recorded demos) pass `createFixtureFetch(...)` to `createGitHubClient({ fetch })`, so the real
 * Octokit client and `createGitHubSource` run unchanged against responses captured once from the real API by
 * `npm run fixtures:github` (scripts/record-github-fixtures.ts), without touching the network.
 *
 * Fixtures never hold request headers or a token: `createRecordingFetch` records responses only, keeping just the
 * allowlisted response headers, and the recording script refuses to write output that mentions either.
 *
 * Runtime-agnostic: uses only the Web `fetch`, `Request`, `Response`, `Headers` and `URL` APIs.
 */

/** The only host fixtures describe (the client's fixed base URL). */
export const GITHUB_FIXTURE_HOST = "api.github.com";

/** Response headers kept in a recording; every other header (rate-limit counters, cookies, ids) is dropped. */
export const GITHUB_FIXTURE_HEADER_ALLOWLIST: readonly string[] = ["content-type", "link"];

/** One recorded request/response pair. */
export interface GitHubFixtureEntry {
  /** Upper-case HTTP method, e.g. `GET`. */
  method: string;
  /**
   * Request path plus its query parameters sorted by name, without scheme or host:
   * `/repos/o/r/pulls/1/files?page=1&per_page=100`.
   */
  path: string;
  status: number;
  /** Response headers, lower-case names (recordings keep only `GITHUB_FIXTURE_HEADER_ALLOWLIST`). */
  headers: Record<string, string>;
  /** JSON response body (recorded when the response's content type is JSON). */
  body?: unknown;
  /** Text response body (raw file contents, sha media type, non-JSON errors). */
  bodyText?: string;
}

/** A set of recorded responses, stored as pretty JSON in `src/core/github/__fixtures__/`. */
export interface GitHubFixture {
  /** ISO timestamp of the recording. */
  recordedAt: string;
  /** What was recorded and how. */
  description: string;
  entries: GitHubFixtureEntry[];
}

export interface FixtureRequestKey {
  method: string;
  /** Host of the request URL (only `api.github.com` is ever served or recorded). */
  host: string;
  /** Path plus sorted query, as stored in `GitHubFixtureEntry.path`. */
  path: string;
}

/**
 * The key a request is recorded and matched under: upper-case method, and the URL's path plus its query parameters
 * sorted by name (so parameter order never matters). Never reads request headers or bodies.
 */
export function fixtureRequestKey(input: string | URL | Request, init?: RequestInit): FixtureRequestKey {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  const params = new URLSearchParams(url.search);
  params.sort();
  const query = params.toString();
  return { method, host: url.host, path: query === "" ? url.pathname : `${url.pathname}?${query}` };
}

function requestSignal(input: string | URL | Request, init?: RequestInit): AbortSignal | null {
  return init?.signal ?? (input instanceof Request ? input.signal : null);
}

function isJsonContentType(contentType: string | null): boolean {
  if (contentType === null) return false;
  const type = contentType.split(";")[0].trim().toLowerCase();
  return type === "application/json" || type.endsWith("+json");
}

/** Statuses whose responses must not carry a body (`new Response` throws otherwise). */
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

function toResponse(entry: GitHubFixtureEntry): Response {
  const body = NULL_BODY_STATUSES.has(entry.status)
    ? null
    : entry.body !== undefined
      ? JSON.stringify(entry.body)
      : (entry.bodyText ?? null);
  return new Response(body, { status: entry.status, headers: entry.headers });
}

/**
 * A fetch that serves recorded entries: the first entry (across `fixtures`, in order) with the request's method and
 * path answers it. Requests for any other host or with no matching entry reject with an `Error` that names the
 * request (`No GitHub fixture matches GET /repos/...`); the network is never touched. An already-aborted signal
 * rejects with its reason, as the real fetch does.
 */
export function createFixtureFetch(fixtures: GitHubFixture | readonly GitHubFixture[]): typeof fetch {
  const list: readonly GitHubFixture[] = Array.isArray(fixtures) ? fixtures : [fixtures as GitHubFixture];
  const entries = list.flatMap((fixture) => fixture.entries);

  const fixtureFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    requestSignal(input, init)?.throwIfAborted();
    const key = fixtureRequestKey(input, init);
    if (key.host !== GITHUB_FIXTURE_HOST) {
      throw new Error(`No GitHub fixture matches ${key.method} ${key.path}: only ${GITHUB_FIXTURE_HOST} is served.`);
    }
    const entry = entries.find((candidate) => candidate.method === key.method && candidate.path === key.path);
    if (!entry) throw new Error(`No GitHub fixture matches ${key.method} ${key.path}.`);
    return toResponse(entry);
  };
  return fixtureFetch as typeof fetch;
}

export interface RecordingFetch {
  /** Pass to `createGitHubClient({ fetch })`; forwards every request to the real fetch and records the response. */
  fetch: typeof fetch;
  /** Copies of the entries recorded so far, in request order. */
  entries(): GitHubFixtureEntry[];
}

/**
 * Wraps a real fetch so every `api.github.com` response is recorded as a `GitHubFixtureEntry`: method, path +
 * sorted query, status, the allowlisted response headers, and the body (`body` for JSON, else `bodyText`).
 * Request headers (and so the `authorization` token) are never read or stored. Responses reach the caller
 * unchanged (the recording reads a clone).
 */
export function createRecordingFetch(realFetch: typeof fetch): RecordingFetch {
  const recorded: GitHubFixtureEntry[] = [];

  const recordingFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const key = fixtureRequestKey(input, init);
    const response = await realFetch(input, init);
    if (key.host !== GITHUB_FIXTURE_HOST) return response;

    const headers: Record<string, string> = {};
    for (const name of GITHUB_FIXTURE_HEADER_ALLOWLIST) {
      const value = response.headers.get(name);
      if (value !== null) headers[name] = value;
    }
    const entry: GitHubFixtureEntry = { method: key.method, path: key.path, status: response.status, headers };
    if (!NULL_BODY_STATUSES.has(response.status)) {
      const text = await response.clone().text();
      if (isJsonContentType(headers["content-type"] ?? null)) {
        try {
          entry.body = JSON.parse(text) as unknown;
        } catch {
          entry.bodyText = text;
        }
      } else {
        entry.bodyText = text;
      }
    }
    recorded.push(entry);
    return response;
  };

  return {
    fetch: recordingFetch as typeof fetch,
    entries: () => recorded.map((entry) => structuredClone(entry)),
  };
}
