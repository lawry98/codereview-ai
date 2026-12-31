import { inspect } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";

import { SourceError, toErrorInfo } from "../errors";
import type { GitHubPrTarget, GitHubRepoTarget } from "../source/types";
import notFoundJson from "./__fixtures__/not-found.json";
import prJson from "./__fixtures__/pr-1.json";
import repoJson from "./__fixtures__/repo.json";
import { createGitHubClient } from "./client";
import {
  createFixtureFetch,
  createRecordingFetch,
  fixtureRequestKey,
  GITHUB_FIXTURE_HEADER_ALLOWLIST,
  type GitHubFixture,
  type GitHubFixtureEntry,
} from "./fixtures";
import { createGitHubSource, type GitHubSourceOptions, MAX_PATCH_CHARS, PATCH_TRUNCATED_MARKER } from "./source";

const PR_FIXTURE = prJson as GitHubFixture;
const REPO_FIXTURE = repoJson as GitHubFixture;
const NOT_FOUND_FIXTURE = notFoundJson as GitHubFixture;
const ALL_FIXTURES = [PR_FIXTURE, REPO_FIXTURE, NOT_FOUND_FIXTURE];

const OWNER = "lawry98";
const REPO = "codereview-ai";
const HEAD_SHA = "a9c2f7f811d69645b124b4553b378d1f93051f39";
const BASE = `/repos/${OWNER}/${REPO}`;
const TOKEN = "ghp_TEST_TOKEN_never_leak_5f3a9c";
const MAX_FILE_BYTES = 200_000;

const PR_TARGET: GitHubPrTarget = { kind: "github_pr", owner: OWNER, repo: REPO, number: 1 };
const REPO_TARGET: GitHubRepoTarget = { kind: "github_repo", owner: OWNER, repo: REPO, ref: HEAD_SHA };

/** The recorded entry for `path` (method GET). */
function recorded(fixture: GitHubFixture, path: string): GitHubFixtureEntry {
  const found = fixture.entries.find((entry) => entry.method === "GET" && entry.path === path);
  if (!found) throw new Error(`fixture has no entry for ${path}`);
  return found;
}

const PULL = recorded(PR_FIXTURE, `${BASE}/pulls/1`).body as {
  title: string;
  body: string;
  html_url: string;
  base: { sha: string };
};
const PULL_FILES = recorded(PR_FIXTURE, `${BASE}/pulls/1/files?page=1&per_page=100`).body as Array<{
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch: string;
}>;
const TREE = recorded(PR_FIXTURE, `${BASE}/git/trees/${HEAD_SHA}?recursive=true`).body as {
  tree: Array<{ path: string; type: string; size?: number }>;
};
const REPO_BODY = recorded(REPO_FIXTURE, BASE).body as {
  description: string;
  default_branch: string;
  html_url: string;
};

function contentPath(path: string, ref = HEAD_SHA): string {
  return `${BASE}/contents/${encodeURIComponent(path)}?ref=${ref}`;
}

function jsonEntry(
  path: string,
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): GitHubFixtureEntry {
  const allHeaders = { "content-type": "application/json; charset=utf-8", ...headers };
  return { method: "GET", path, status, headers: allHeaders, body };
}

function textEntry(path: string, text: string, contentType = "application/vnd.github.v3.raw; charset=utf-8") {
  return { method: "GET", path, status: 200, headers: { "content-type": contentType }, bodyText: text };
}

function fixture(entries: GitHubFixtureEntry[]): GitHubFixture {
  return { recordedAt: "2026-01-01T00:00:00.000Z", description: "synthetic", entries };
}

/**
 * Wraps a fetch to log each request (`GET /path?query`) and the signal it ran under. A plain function, not
 * `vi.fn()`: a mock would keep the raw request headers (with any token) in its call log.
 */
function counted(fetchImpl: typeof fetch) {
  const requests: string[] = [];
  const signals: Array<AbortSignal | null> = [];
  const wrapped = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const key = fixtureRequestKey(input, init);
    requests.push(`${key.method} ${key.path}`);
    signals.push(init?.signal ?? null);
    return fetchImpl(input, init);
  };
  return { fetch: wrapped as typeof fetch, requests, signals };
}

function makeSource(
  target: GitHubPrTarget | GitHubRepoTarget,
  fixtures: GitHubFixture | GitHubFixture[],
  options: Partial<GitHubSourceOptions> & { token?: string | null } = {},
) {
  const { token = null, ...sourceOptions } = options;
  const log = counted(createFixtureFetch(fixtures));
  const client = createGitHubClient({ token, fetch: log.fetch });
  const source = createGitHubSource(target, { client, maxFileBytes: MAX_FILE_BYTES, ...sourceOptions });
  return { source, ...log };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

async function sourceError(promise: Promise<unknown>): Promise<SourceError> {
  const error = await rejection(promise);
  expect(error).toBeInstanceOf(SourceError);
  return error as SourceError;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("createGitHubSource: pull request (recorded fixture)", () => {
  it("reports PR info: label, title, description, head and base shas, URL", async () => {
    const { source } = makeSource(PR_TARGET, PR_FIXTURE);
    expect(source.kind).toBe("github_pr");
    expect(await source.info()).toEqual({
      kind: "github_pr",
      label: "lawry98/codereview-ai#1",
      title: PULL.title,
      description: PULL.body,
      ref: HEAD_SHA,
      baseRef: PULL.base.sha,
      url: "https://github.com/lawry98/codereview-ai/pull/1",
      visibility: "public",
      changedFileCount: 3,
    });
    expect(PULL.base.sha).toMatch(/^[0-9a-f]{40}$/);
  });

  it("lists the 3 changed files with statuses, line counts and patches", async () => {
    const { source } = makeSource(PR_TARGET, PR_FIXTURE);
    const files = await source.changedFiles();
    expect(files).toHaveLength(3);
    expect(files?.map((file) => file.path)).toEqual([
      "README.md",
      "src/app/api/analyze/route.ts",
      "src/lib/anthropic.ts",
    ]);
    files?.forEach((file, index) => {
      const raw = PULL_FILES[index];
      expect(file).toEqual({
        path: raw.filename,
        previousPath: null,
        status: "modified",
        additions: raw.additions,
        deletions: raw.deletions,
        patch: raw.patch,
      });
      expect(file.patch).toContain("@@");
    });
  });

  it("lists every blob at the head sha, sorted, with tree sizes and no directories", async () => {
    const { source } = makeSource(PR_TARGET, PR_FIXTURE);
    const files = await source.listFiles();
    const blobs = TREE.tree.filter((entry) => entry.type === "blob");
    const directories = new Set(TREE.tree.filter((entry) => entry.type === "tree").map((entry) => entry.path));

    expect(directories.size).toBeGreaterThan(0);
    expect(files).toHaveLength(blobs.length);
    expect(files.map((file) => file.path)).toContain("package.json");
    expect(files.some((file) => directories.has(file.path))).toBe(false);
    expect(files.map((file) => file.path)).toEqual([...files.map((file) => file.path)].sort());
    for (const file of files) {
      expect(file.size).toBe(blobs.find((blob) => blob.path === file.path)?.size);
    }
  });

  it("reads package.json and each changed file exactly as recorded", async () => {
    const { source } = makeSource(PR_TARGET, PR_FIXTURE);
    const pkg = await source.readFile("package.json");
    expect(pkg.path).toBe("package.json");
    expect(pkg.content).toBe(recorded(PR_FIXTURE, contentPath("package.json")).bodyText);
    expect(pkg.size).toBe(TREE.tree.find((entry) => entry.path === "package.json")?.size);
    expect(JSON.parse(pkg.content)).toHaveProperty("name", "codereview-ai");

    for (const path of ["README.md", "src/app/api/analyze/route.ts", "./src//lib/anthropic.ts"]) {
      const file = await source.readFile(path);
      expect(file.content).toBe(recorded(PR_FIXTURE, contentPath(file.path)).bodyText);
    }
  });

  it("memoises info, changed files and the tree (one request each)", async () => {
    const { source, requests } = makeSource(PR_TARGET, PR_FIXTURE);
    await Promise.all([source.info(), source.info(), source.listFiles()]);
    await source.changedFiles();
    await source.changedFiles();
    await source.listFiles();
    await source.info();
    expect(requests).toEqual([
      `GET ${BASE}/pulls/1`,
      `GET ${BASE}/git/trees/${HEAD_SHA}?recursive=true`,
      `GET ${BASE}/pulls/1/files?page=1&per_page=100`,
    ]);
  });

  it("returns copies, so callers cannot change the memoised state", async () => {
    const { source } = makeSource(PR_TARGET, PR_FIXTURE);
    const first = await source.changedFiles();
    first![0].path = "changed";
    (await source.listFiles()).pop();
    expect((await source.changedFiles())?.[0].path).toBe("README.md");
    expect(await source.listFiles()).toHaveLength(TREE.tree.filter((entry) => entry.type === "blob").length);
  });

  it("refuses a path that is not in the tree with not_found and no request", async () => {
    const { source, requests } = makeSource(PR_TARGET, PR_FIXTURE);
    await source.listFiles();
    const before = requests.length;
    for (const path of ["missing.ts", "src", "src/app"]) {
      const error = await sourceError(source.readFile(path));
      expect(error.code).toBe("source_not_found");
    }
    expect(requests).toHaveLength(before);
  });

  it("refuses a file over maxFileBytes (by tree size) with too_large and no request", async () => {
    const { source, requests } = makeSource(PR_TARGET, PR_FIXTURE, { maxFileBytes: 10 });
    await source.listFiles();
    const before = requests.length;
    const error = await sourceError(source.readFile("package.json"));
    expect(error.code).toBe("source_too_large");
    expect(requests).toHaveLength(before);
  });

  it("rejects traversal and absolute paths with invalid_path before any request", async () => {
    const { source, requests } = makeSource(PR_TARGET, PR_FIXTURE);
    for (const path of ["../x", "src/../../etc/passwd", "/etc/passwd", "a\\b", ""]) {
      expect((await sourceError(source.readFile(path))).code).toBe("source_invalid_path");
    }
    expect(requests).toHaveLength(0);
  });

  it("passes the caller's signal to every request", async () => {
    const { source, signals } = makeSource(PR_TARGET, PR_FIXTURE);
    const controller = new AbortController();
    await source.readFile("package.json", { signal: controller.signal });
    expect(signals).toHaveLength(3);
    for (const signal of signals) expect(signal).toBe(controller.signal);
  });

  it("rejects with the abort reason when the signal is aborted, before or during a request", async () => {
    const { source, requests } = makeSource(PR_TARGET, PR_FIXTURE);
    const reason = new Error("caller gave up");
    expect(await rejection(source.info({ signal: AbortSignal.abort(reason) }))).toBe(reason);
    expect(requests).toHaveLength(0);

    let started!: () => void;
    const fetchStarted = new Promise<void>((resolve) => (started = resolve));
    const hanging = (async (_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
        started();
      })) as typeof fetch;
    const client = createGitHubClient({ fetch: hanging });
    const slow = createGitHubSource(PR_TARGET, { client, maxFileBytes: MAX_FILE_BYTES });
    const controller = new AbortController();
    const pending = rejection(slow.info({ signal: controller.signal }));
    await fetchStarted;
    const deadline = new DOMException("deadline", "TimeoutError");
    controller.abort(deadline);
    expect(await pending).toBe(deadline);
  });
});

describe("createGitHubSource: errors", () => {
  it("maps the recorded 404 to source_not_found", async () => {
    const { source } = makeSource({ ...PR_TARGET, number: 999_999 }, NOT_FOUND_FIXTURE);
    const error = await sourceError(source.info());
    expect(error.code).toBe("source_not_found");
    expect(error.status).toBe(404);
    expect(error.retryable).toBe(false);
  });

  it("maps a 403 with x-ratelimit-remaining: 0 to source_rate_limit", async () => {
    const limited = fixture([
      jsonEntry(`${BASE}/pulls/1`, { message: "API rate limit exceeded" }, 403, { "x-ratelimit-remaining": "0" }),
    ]);
    const { source } = makeSource(PR_TARGET, limited);
    const error = await sourceError(source.info());
    expect(error.code).toBe("source_rate_limit");
    expect(error.retryable).toBe(true);
    expect(error.message).toContain("GITHUB_TOKEN");
  });

  it("words messages for an authenticated client and never leaks the token", async () => {
    const { source } = makeSource({ ...PR_TARGET, number: 999_999 }, NOT_FOUND_FIXTURE, { token: TOKEN });
    const error = await sourceError(source.info());
    expect(error.code).toBe("source_not_found");
    expect(error.message).toContain("GITHUB_TOKEN cannot access it");
    expect(inspect(error, { depth: Infinity })).not.toContain(TOKEN);

    const anonymous = makeSource({ ...PR_TARGET, number: 999_999 }, NOT_FOUND_FIXTURE).source;
    expect((await sourceError(anonymous.info())).message).toContain("Private repositories need a GITHUB_TOKEN");

    const explicit = makeSource({ ...PR_TARGET, number: 999_999 }, NOT_FOUND_FIXTURE, { authenticated: true });
    expect((await sourceError(explicit.source.info())).message).toContain("GITHUB_TOKEN cannot access it");
  });

  it("forgets a failed load so the next call retries", async () => {
    let calls = 0;
    const replay = createFixtureFetch(PR_FIXTURE);
    const flaky = (async (input: string | URL | Request, init?: RequestInit) => {
      calls += 1;
      if (calls === 1) return new Response("boom", { status: 502, headers: { "content-type": "text/plain" } });
      return replay(input, init);
    }) as typeof fetch;
    const source = createGitHubSource(PR_TARGET, { client: createGitHubClient({ fetch: flaky }), maxFileBytes: 1_000 });
    const error = await sourceError(source.info());
    expect(error.code).toBe("source_unavailable");
    expect(error.retryable).toBe(true);
    expect((await source.info()).ref).toBe(HEAD_SHA);
  });

  it("surfaces an unmatched fixture request as unavailable, naming the request in the cause", async () => {
    const { source } = makeSource(PR_TARGET, fixture([]));
    const error = await sourceError(source.info());
    expect(error.code).toBe("source_unavailable");
    expect(inspect(error, { depth: Infinity })).toContain(`No GitHub fixture matches GET ${BASE}/pulls/1`);
  });

  it("refuses a malformed response instead of guessing", async () => {
    const { source } = makeSource(PR_TARGET, fixture([jsonEntry(`${BASE}/pulls/1`, { title: "no head" })]));
    expect((await sourceError(source.info())).code).toBe("source_unavailable");
  });
});

describe("createGitHubSource: repository target", () => {
  it("resolves the pinned ref to its sha and has no changed files (recorded fixture)", async () => {
    const { source, requests } = makeSource(REPO_TARGET, REPO_FIXTURE);
    expect(source.kind).toBe("github_repo");
    expect(await source.info()).toEqual({
      kind: "github_repo",
      label: `lawry98/codereview-ai@${HEAD_SHA}`,
      title: null,
      description: REPO_BODY.description,
      ref: HEAD_SHA,
      baseRef: null,
      url: REPO_BODY.html_url,
      visibility: "public",
    });
    expect(await source.changedFiles()).toBeNull();
    const files = await source.listFiles();
    expect(files).toHaveLength(48);
    expect((await source.readFile("package.json")).content).toBe(
      recorded(REPO_FIXTURE, contentPath("package.json")).bodyText,
    );
    expect(requests).toEqual([
      `GET ${BASE}`,
      `GET ${BASE}/commits/${HEAD_SHA}`,
      `GET ${BASE}/git/trees/${HEAD_SHA}?recursive=true`,
      `GET ${contentPath("package.json")}`,
    ]);
  });

  it("resolves a null ref through the default branch", async () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const defaultBranch = fixture([
      recorded(REPO_FIXTURE, BASE),
      textEntry(`${BASE}/commits/${REPO_BODY.default_branch}`, sha, "application/vnd.github.v3.sha; charset=utf-8"),
    ]);
    const { source, requests } = makeSource({ ...REPO_TARGET, ref: null }, defaultBranch);
    const info = await source.info();
    expect(info.label).toBe("lawry98/codereview-ai");
    expect(info.ref).toBe(sha);
    expect(requests[1]).toBe(`GET ${BASE}/commits/${REPO_BODY.default_branch}`);
  });

  it("accepts a full commit object when the sha media type is not honoured", async () => {
    const sha = "89abcdef0123456789abcdef0123456789abcdef";
    const commitObject = fixture([recorded(REPO_FIXTURE, BASE), jsonEntry(`${BASE}/commits/v1.0`, { sha })]);
    const { source } = makeSource({ ...REPO_TARGET, ref: "v1.0" }, commitObject);
    expect((await source.info()).ref).toBe(sha);
  });

  it("maps an unknown ref (422) to source_not_found", async () => {
    const unknownRef = fixture([
      recorded(REPO_FIXTURE, BASE),
      jsonEntry(`${BASE}/commits/nope`, { message: "No commit found for SHA: nope" }, 422),
    ]);
    const { source } = makeSource({ ...REPO_TARGET, ref: "nope" }, unknownRef);
    expect((await sourceError(source.info())).code).toBe("source_not_found");
  });
});

describe("createGitHubSource: synthetic responses", () => {
  const SHA = "1111111111111111111111111111111111111111";
  const pull = jsonEntry(`${BASE}/pulls/7`, { title: "t", body: null, html_url: null, head: { sha: SHA }, base: {} });
  const target: GitHubPrTarget = { ...PR_TARGET, number: 7 };

  function treeEntry(entries: unknown[], truncated = false): GitHubFixtureEntry {
    return jsonEntry(`${BASE}/git/trees/${SHA}?recursive=true`, { sha: SHA, tree: entries, truncated });
  }

  it("maps statuses, renames and missing patches, cuts long patches and skips unsafe paths", async () => {
    const longPatch = Array.from({ length: 2_000 }, (_, i) => `+line ${i} ${"x".repeat(20)}`).join("\n");
    const files = fixture([
      pull,
      jsonEntry(`${BASE}/pulls/7/files?page=1&per_page=100`, [
        { filename: "a.ts", status: "added", additions: 2, deletions: 0, patch: "@@ -0,0 +1,2 @@\n+a\n+b" },
        { filename: "b.png", status: "modified", additions: 0, deletions: 0 },
        { filename: "new.ts", previous_filename: "old.ts", status: "renamed", additions: 0, deletions: 0 },
        { filename: "c.ts", status: "copied", additions: 1, deletions: 0, patch: "+c" },
        { filename: "d.ts", status: "removed", additions: 0, deletions: 3, patch: "-d" },
        { filename: "e.ts", status: "changed", additions: 1, deletions: 1, patch: longPatch },
        { filename: "../evil.ts", status: "added", additions: 1, deletions: 0, patch: "+x" },
      ]),
    ]);
    const { source } = makeSource(target, files);
    const info = await source.info();
    expect(info).toMatchObject({ title: "t", description: null, url: null, baseRef: null, ref: SHA });

    const changed = (await source.changedFiles())!;
    expect(changed.map((file) => [file.path, file.status, file.previousPath])).toEqual([
      ["a.ts", "added", null],
      ["b.png", "modified", null],
      ["new.ts", "renamed", "old.ts"],
      ["c.ts", "other", null],
      ["d.ts", "removed", null],
      ["e.ts", "other", null],
    ]);
    expect(changed[0].patch).toBe("@@ -0,0 +1,2 @@\n+a\n+b");
    expect(changed[1].patch).toBeNull();
    const cut = changed[5].patch!;
    expect(longPatch.length).toBeGreaterThan(MAX_PATCH_CHARS);
    expect(cut.length).toBeLessThanOrEqual(MAX_PATCH_CHARS);
    expect(cut.endsWith(`\n${PATCH_TRUNCATED_MARKER}`)).toBe(true);
    expect(longPatch.startsWith(cut.slice(0, -PATCH_TRUNCATED_MARKER.length - 1))).toBe(true);
    expect(cut.split("\n").at(-2)).toMatch(/^\+line \d+ x{20}$/);
  });

  it("pages through changed files up to maxChangedFiles", async () => {
    const page = (start: number, size: number) =>
      Array.from({ length: size }, (_, i) => ({
        filename: `f${start + i}.ts`,
        status: "added",
        additions: 1,
        deletions: 0,
      }));
    const pages = fixture([
      pull,
      jsonEntry(`${BASE}/pulls/7/files?page=1&per_page=100`, page(0, 100)),
      jsonEntry(`${BASE}/pulls/7/files?page=2&per_page=100`, page(100, 100)),
      jsonEntry(`${BASE}/pulls/7/files?page=3&per_page=100`, page(200, 40)),
    ]);
    const capped = makeSource(target, pages, { maxChangedFiles: 150 });
    const files = (await capped.source.changedFiles())!;
    expect(files).toHaveLength(150);
    expect(files.at(-1)?.path).toBe("f149.ts");
    expect(capped.requests).toHaveLength(2);

    const all = makeSource(target, pages);
    expect(await all.source.changedFiles()).toHaveLength(240);
    expect(all.requests).toHaveLength(3);

    const onePage = fixture([pull, jsonEntry(`${BASE}/pulls/7/files?page=1&per_page=5`, page(0, 5))]);
    const small = makeSource(target, onePage, { maxChangedFiles: 5 });
    expect(await small.source.changedFiles()).toHaveLength(5);
    expect(small.requests).toEqual([`GET ${BASE}/pulls/7/files?page=1&per_page=5`]);
  });

  it("lists blobs only (no trees, submodules, symlinks, bad paths), accepts truncated trees, caps", async () => {
    const tree = treeEntry(
      [
        { path: "src", mode: "040000", type: "tree" },
        { path: "src/z.ts", mode: "100644", type: "blob", size: 5 },
        { path: "src/a.ts", mode: "100644", type: "blob", size: 7 },
        { path: "vendor/lib", mode: "160000", type: "commit" },
        { path: "link", mode: "120000", type: "blob", size: 11 },
        { path: "bad\\name.ts", mode: "100644", type: "blob", size: 1 },
        { path: "README.md", mode: "100755", type: "blob", size: 3 },
      ],
      true,
    );
    const { source } = makeSource(target, fixture([pull, tree]));
    expect(await source.listFiles()).toEqual([
      { path: "README.md", size: 3 },
      { path: "src/a.ts", size: 7 },
      { path: "src/z.ts", size: 5 },
    ]);
    expect((await sourceError(source.readFile("link"))).code).toBe("source_not_found");

    const capped = makeSource(target, fixture([pull, tree]), { maxTreeEntries: 2 });
    expect((await capped.source.listFiles()).map((file) => file.path)).toEqual(["README.md", "src/a.ts"]);
    expect((await sourceError(capped.source.readFile("src/z.ts"))).code).toBe("source_not_found");
  });

  it("refuses binary content, from text or byte responses, and decodes byte responses", async () => {
    const tree = treeEntry([
      { path: "nul.txt", mode: "100644", type: "blob", size: 9 },
      { path: "bytes.bin", mode: "100644", type: "blob", size: 9 },
      { path: "text.bin", mode: "100644", type: "blob", size: 6 },
    ]);
    const { source } = makeSource(
      target,
      fixture([
        pull,
        tree,
        textEntry(contentPath("nul.txt", SHA), "abc\u0000defg"),
        textEntry(contentPath("bytes.bin", SHA), "abc\u0000defg", "application/octet-stream"),
        textEntry(contentPath("text.bin", SHA), "héllo", "application/octet-stream"),
      ]),
    );
    expect((await sourceError(source.readFile("nul.txt"))).code).toBe("source_binary");
    expect((await sourceError(source.readFile("bytes.bin"))).code).toBe("source_binary");
    expect(await source.readFile("text.bin")).toEqual({ path: "text.bin", content: "héllo", size: 6 });
  });

  it("refuses content larger than maxFileBytes even when the tree reports a small size", async () => {
    const tree = treeEntry([{ path: "a.ts", mode: "100644", type: "blob", size: 4 }]);
    const { source } = makeSource(target, fixture([pull, tree, textEntry(contentPath("a.ts", SHA), "x".repeat(50))]), {
      maxFileBytes: 20,
    });
    expect((await sourceError(source.readFile("a.ts"))).code).toBe("source_too_large");
  });
});

describe("createGitHubSource: who can read the repository", () => {
  const SHA = "2222222222222222222222222222222222222222";
  const PR: GitHubPrTarget = { ...PR_TARGET, number: 7 };
  const BRANCH: GitHubRepoTarget = { ...REPO_TARGET, ref: "main" };
  const PULL_PATH = `${BASE}/pulls/7`;
  const SSO = { "x-github-sso": "required; url=https://github.com/orgs/acme/sso" };

  function pullOf(repository: unknown, extra: object = {}): GitHubFixtureEntry {
    const base = { sha: SHA, repo: repository };
    return jsonEntry(PULL_PATH, { title: "t", body: null, html_url: null, head: { sha: SHA }, base, ...extra });
  }

  /** Everything after the first request, so a refused source could read on if it wanted to. */
  const rest = [
    jsonEntry(`${PULL_PATH}/files?page=1&per_page=100`, [
      { filename: "a.ts", status: "added", additions: 1, deletions: 0, patch: "@@ -0,0 +1 @@\n+a" },
    ]),
    textEntry(`${BASE}/commits/main`, SHA, "application/vnd.github.v3.sha; charset=utf-8"),
    jsonEntry(`${BASE}/git/trees/${SHA}?recursive=true`, {
      sha: SHA,
      tree: [{ path: "a.ts", mode: "100644", type: "blob", size: 1 }],
    }),
    textEntry(contentPath("a.ts", SHA), "a"),
  ];

  /** A pull request and a branch of a repository with these fields. */
  function targets(repository: object | null): Array<[GitHubPrTarget | GitHubRepoTarget, GitHubFixture]> {
    return [
      [PR, fixture([pullOf(repository), ...rest])],
      [BRANCH, fixture([jsonEntry(BASE, { default_branch: "main", ...repository }), ...rest])],
    ];
  }

  it.each<[string, object | null, "public" | "private"]>([
    ["private: false", { private: false }, "public"],
    ["public in both fields", { private: false, visibility: "public" }, "public"],
    ["private", { private: true, visibility: "private" }, "private"],
    ["internal", { private: true, visibility: "internal" }, "private"],
    ["fields that contradict each other", { private: false, visibility: "internal" }, "private"],
    ["an unknown visibility", { private: false, visibility: null }, "private"],
    ["no fields", {}, "private"],
    ["a wrong type", { private: "false" }, "private"],
    ["no repository", null, "private"],
  ])("is known for %s, and by default nothing is refused", async (_name, repository, visibility) => {
    for (const [target, fixtures] of targets(repository)) {
      const { source } = makeSource(target, fixtures);
      expect((await source.info()).visibility).toBe(visibility);
      expect((await source.readFile("a.ts")).content).toBe("a");
      expect(await source.changedFiles()).toEqual(target.kind === "github_pr" ? [expect.any(Object)] : null);
    }
  });

  it.each([
    [300, 300],
    [0, 0],
    [undefined, undefined],
    [null, undefined],
    ["3", undefined],
    [-1, undefined],
    [1.5, undefined],
  ])("takes GitHub's count of changed files only as a whole number (%s)", async (changed_files, count) => {
    const { source } = makeSource(PR, fixture([pullOf({ private: false }, { changed_files })]));
    const info = await source.info();
    expect(info.changedFileCount).toBe(count);
    expect("changedFileCount" in info).toBe(count !== undefined);
  });

  it("goes by the base repository of a pull request, not by the fork", async () => {
    for (const fork of [null, { private: true }]) {
      const pull = pullOf({ private: false, visibility: "public" }, { head: { sha: SHA, repo: fork } });
      const { source } = makeSource(PR, fixture([pull, ...rest]), { publicOnly: true });
      expect((await source.info()).visibility).toBe("public");
      expect(await source.changedFiles()).toHaveLength(1);
    }
    const intoPrivate = pullOf({ private: true }, { head: { sha: SHA, repo: { private: false } } });
    const { source } = makeSource(PR, fixture([intoPrivate, ...rest]), { publicOnly: true });
    expect((await sourceError(source.info())).code).toBe("source_not_found");
  });

  it("goes by the repository that answers when the old name redirects", async () => {
    const moved = { full_name: "acme/secret-app", html_url: "https://github.com/acme/secret-app" };
    for (const [target, fixtures] of targets({ ...moved, private: true, visibility: "private" })) {
      const { source, requests } = makeSource(target, fixtures, { publicOnly: true, token: TOKEN });
      const error = await sourceError(source.info());
      expect(error.code).toBe("source_not_found");
      expect(inspect(error, { depth: Infinity })).not.toContain("secret-app");
      expect(requests).toHaveLength(1);
    }
    for (const [target, fixtures] of targets({ ...moved, private: false, visibility: "public" })) {
      expect((await makeSource(target, fixtures, { publicOnly: true }).source.info()).visibility).toBe("public");
    }
  });

  it.each([
    ["without a token", null],
    ["with a token", TOKEN],
  ])("publicOnly %s: a repository that is not public is the same as none, after one request", async (_name, token) => {
    const refusals: Array<[string, (path: string, pull: boolean) => GitHubFixtureEntry]> = [
      ["404", (path) => jsonEntry(path, { message: "Not Found" }, 404)],
      ["private", (path, pull) => (pull ? pullOf({ private: true }) : jsonEntry(path, { private: true }))],
      [
        "internal",
        (path, pull) => {
          const internal = { private: true, visibility: "internal" };
          return pull ? pullOf(internal) : jsonEntry(path, internal);
        },
      ],
      ["no proof", (path, pull) => (pull ? pullOf(undefined) : jsonEntry(path, { default_branch: "main" }))],
      ["403 behind single sign-on", (path) => jsonEntry(path, { message: "Resource protected" }, 403, SSO)],
    ];
    for (const target of [PR, BRANCH]) {
      const isPull = target.kind === "github_pr";
      const path = isPull ? PULL_PATH : BASE;
      const seen = new Set<string>();
      for (const [name, answer] of refusals) {
        const { source, requests } = makeSource(target, fixture([answer(path, isPull), ...rest]), { publicOnly: true, token });
        const error = await sourceError(source.info());
        seen.add(JSON.stringify({ ...toErrorInfo(error), name: error.name, kind: error.kind, status: error.status }));
        expect(requests, name).toEqual([`GET ${path}`]);
      }
      expect([...seen]).toHaveLength(1);
      expect([...seen][0]).toContain('"code":"source_not_found"');
    }
  });

  it("publicOnly reads nothing of a private repository, whatever is asked for first", async () => {
    for (const [target, fixtures] of targets({ private: true })) {
      const path = target.kind === "github_pr" ? PULL_PATH : BASE;
      for (const method of ["listFiles", "changedFiles", "readFile"] as const) {
        if (target.kind === "github_repo" && method === "changedFiles") continue; // null without a request
        const { source, requests } = makeSource(target, fixtures, { publicOnly: true });
        const call = method === "readFile" ? source.readFile("a.ts") : source[method]();
        expect((await sourceError(call)).code).toBe("source_not_found");
        expect(requests).toEqual([`GET ${path}`]);
      }
    }
  });

  it("publicOnly reads a public repository with the same requests as before", async () => {
    for (const [target, fixtures] of targets({ private: false, visibility: "public" })) {
      const reads = [false, true].map(async (publicOnly) => {
        const { source, requests } = makeSource(target, fixtures, { publicOnly });
        await source.info();
        await source.changedFiles();
        await source.readFile("a.ts");
        return requests;
      });
      const [open, strict] = await Promise.all(reads);
      expect(strict).toEqual(open);
    }
  });

  it("publicOnly still tells a refused token and a rate limit from a missing repository", async () => {
    const answers: Array<[number, Record<string, string>, string]> = [
      [401, {}, "source_auth"],
      [403, { "x-ratelimit-remaining": "0" }, "source_rate_limit"],
      [403, { "retry-after": "60" }, "source_rate_limit"],
      [429, {}, "source_rate_limit"],
      [503, {}, "source_unavailable"],
    ];
    for (const [status, headers, code] of answers) {
      const limited = fixture([jsonEntry(PULL_PATH, { message: "no" }, status, headers)]);
      const { source } = makeSource(PR, limited, { publicOnly: true });
      expect((await sourceError(source.info())).code).toBe(code);
    }
  });

  it("a 403 says what it is without publicOnly, and once the repository is known to be public", async () => {
    const forbidden = fixture([jsonEntry(PULL_PATH, { message: "Resource protected" }, 403, SSO)]);
    expect((await sourceError(makeSource(PR, forbidden).source.info())).code).toBe("source_auth");

    const noFiles = fixture([
      pullOf({ private: false }),
      jsonEntry(`${PULL_PATH}/files?page=1&per_page=100`, { message: "Forbidden" }, 403),
    ]);
    const { source } = makeSource(PR, noFiles, { publicOnly: true });
    expect((await sourceError(source.changedFiles())).code).toBe("source_auth");
  });
});

describe("fixture and recording fetch", () => {
  it("serves entries by method and path with query order ignored, across several fixtures", async () => {
    const fetchImpl = createFixtureFetch([
      fixture([jsonEntry("/a?x=1&y=2", { ok: "a" })]),
      fixture([textEntry("/b", "plain", "text/plain")]),
    ]);
    const a = await fetchImpl("https://api.github.com/a?y=2&x=1");
    expect(a.status).toBe(200);
    expect(a.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(await a.json()).toEqual({ ok: "a" });
    expect(await (await fetchImpl(new URL("https://api.github.com/b"))).text()).toBe("plain");
  });

  it("rejects unmatched requests and other hosts by name, without touching the network", async () => {
    const network = vi.fn(async () => new Response("network"));
    vi.stubGlobal("fetch", network);
    const fetchImpl = createFixtureFetch(PR_FIXTURE);
    await expect(fetchImpl("https://api.github.com/repos/o/r?b=1&a=2")).rejects.toThrow(
      "No GitHub fixture matches GET /repos/o/r?a=2&b=1.",
    );
    await expect(fetchImpl(`https://api.github.com${BASE}/pulls/1`, { method: "POST" })).rejects.toThrow(
      `No GitHub fixture matches POST ${BASE}/pulls/1.`,
    );
    await expect(fetchImpl(`https://evil.example${BASE}/pulls/1`)).rejects.toThrow("only api.github.com is served");
    expect(network).not.toHaveBeenCalled();
  });

  it("records responses with allowlisted headers only and never request headers", async () => {
    const real = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/raw")) {
        return new Response("file text", { status: 200, headers: { "content-type": "application/vnd.github.raw" } });
      }
      return new Response(JSON.stringify({ id: 1 }), {
        status: 200,
        headers: {
          "content-type": "application/json; charset=utf-8",
          link: '<https://api.github.com/x?page=2>; rel="next"',
          "x-ratelimit-remaining": "4999",
          "set-cookie": "session=secret",
        },
      });
    }) as typeof fetch;
    const recorder = createRecordingFetch(real);
    const response = await recorder.fetch("https://api.github.com/x?b=2&a=1", {
      headers: { authorization: `token ${TOKEN}` },
    });
    expect(await response.json()).toEqual({ id: 1 });
    await recorder.fetch("https://api.github.com/raw", { headers: { authorization: `token ${TOKEN}` } });
    await recorder.fetch("https://elsewhere.example/x");

    const entries = recorder.entries();
    expect(entries).toEqual([
      {
        method: "GET",
        path: "/x?a=1&b=2",
        status: 200,
        headers: {
          "content-type": "application/json; charset=utf-8",
          link: '<https://api.github.com/x?page=2>; rel="next"',
        },
        body: { id: 1 },
      },
      {
        method: "GET",
        path: "/raw",
        status: 200,
        headers: { "content-type": "application/vnd.github.raw" },
        bodyText: "file text",
      },
    ]);
    const serialised = JSON.stringify(entries);
    expect(serialised).not.toContain(TOKEN);
    expect(serialised).not.toMatch(/authorization|secret|ratelimit/i);

    // Recorded entries replay to the same responses.
    const replayed = await createFixtureFetch(fixture(entries))("https://api.github.com/raw");
    expect(await replayed.text()).toBe("file text");
  });

  it("committed fixtures hold no token, no auth header and only allowlisted headers", () => {
    for (const recordedFixture of ALL_FIXTURES) {
      expect(recordedFixture.recordedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(JSON.stringify(recordedFixture)).not.toMatch(/authorization|ghp_|gho_|ghs_|github_pat_/i);
      for (const entry of recordedFixture.entries) {
        expect(entry.path.startsWith("/repos/lawry98/codereview-ai")).toBe(true);
        for (const name of Object.keys(entry.headers)) expect(GITHUB_FIXTURE_HEADER_ALLOWLIST).toContain(name);
      }
    }
  });
});
