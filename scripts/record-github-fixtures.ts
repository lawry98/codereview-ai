/**
 * Records the GitHub API fixtures the tests replay (`npm run fixtures:github`).
 *
 * Runs the real `createGitHubSource` against api.github.com through `createRecordingFetch`, so the fixtures hold
 * exactly the requests the source makes and the responses GitHub returned:
 *   - pr-1.json       PR lawry98/codereview-ai#1: info, changed files, file list, every changed file present at the
 *                     head sha, and package.json;
 *   - repo.json       the repository at PR #1's head sha: info, file list, package.json and the files the default
 *                     Mock agent reads in its list_files flow (the first `MOCK_AGENT_MAX_READS` paths with a language);
 *   - not-found.json  PR #999999: the 404.
 *
 * Needs GITHUB_TOKEN (exits 1 without it). Refuses to write any output that contains the token value or the word
 * "authorization", and output over 500 KB.
 *
 * Node's built-in fetch ignores HTTPS_PROXY unless NODE_USE_ENV_PROXY=1 is set (Node >= 22.21): behind a proxy that
 * injects the real credential, run `NODE_USE_ENV_PROXY=1 npm run fixtures:github`.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { DEFAULT_AGENT_LIMITS } from "../src/core/agent/types";
import { SourceError } from "../src/core/errors";
import { createGitHubClient } from "../src/core/github/client";
import { createRecordingFetch, type GitHubFixture } from "../src/core/github/fixtures";
import { createGitHubSource } from "../src/core/github/source";
import { MOCK_AGENT_MAX_READS } from "../src/core/llm/mock-agent";
import { languageFromPath } from "../src/core/source/paths";
import type { CodeSource, ReviewTarget } from "../src/core/source/types";

const OWNER = "lawry98";
const REPO = "codereview-ai";
const PR_NUMBER = 1;
/** Head sha of PR #1: the pinned revision of the repository fixture. */
const PINNED_SHA = "a9c2f7f811d69645b124b4553b378d1f93051f39";
const MISSING_PR_NUMBER = 999_999;
const MAX_TOTAL_BYTES = 500 * 1024;
const OUTPUT_DIR = resolve(process.cwd(), "src/core/github/__fixtures__");

async function record(
  token: string,
  target: ReviewTarget,
  description: string,
  run: (source: CodeSource) => Promise<void>,
): Promise<GitHubFixture> {
  const recorder = createRecordingFetch((...args) => globalThis.fetch(...args));
  const client = createGitHubClient({ token, fetch: recorder.fetch });
  const source = createGitHubSource(target, {
    client,
    maxFileBytes: DEFAULT_AGENT_LIMITS.maxFileBytes,
    authenticated: true,
  });
  await run(source);
  return { recordedAt: new Date().toISOString(), description, entries: recorder.entries() };
}

async function recordPullRequest(token: string): Promise<GitHubFixture> {
  const target: ReviewTarget = { kind: "github_pr", owner: OWNER, repo: REPO, number: PR_NUMBER };
  return record(
    token,
    target,
    `PR ${OWNER}/${REPO}#${PR_NUMBER}: info, changedFiles, listFiles, readFile of each changed file present at the ` +
      "head sha and package.json (recorded by scripts/record-github-fixtures.ts).",
    async (source) => {
      const info = await source.info();
      const changed = (await source.changedFiles()) ?? [];
      const files = await source.listFiles();
      const listed = new Set(files.map((file) => file.path));
      const toRead = changed.filter((file) => file.status !== "removed" && listed.has(file.path)).map((f) => f.path);
      if (!toRead.includes("package.json")) toRead.push("package.json");
      for (const path of toRead) await source.readFile(path);
      console.log(
        `  ${info.label} @ ${info.ref}: ${changed.length} changed files, ${files.length} blobs, read ${toRead.length}`,
      );
      if (info.ref !== PINNED_SHA) console.warn(`  warning: head sha is ${info.ref}, expected ${PINNED_SHA}`);
    },
  );
}

async function recordRepository(token: string): Promise<GitHubFixture> {
  const target: ReviewTarget = { kind: "github_repo", owner: OWNER, repo: REPO, ref: PINNED_SHA };
  return record(
    token,
    target,
    `Repository ${OWNER}/${REPO} at ${PINNED_SHA} (PR #${PR_NUMBER}'s head): info, listFiles, readFile package.json ` +
      "and the first files by path with a known language (recorded by scripts/record-github-fixtures.ts).",
    async (source) => {
      const info = await source.info();
      const files = await source.listFiles();
      // What the default Mock agent reads after list_files (listing order is by path), so a repository review
      // replays end to end (src/core/agent/review-target.test.ts).
      const reviewable = files
        .map((file) => file.path)
        .filter((path) => languageFromPath(path) !== null)
        .slice(0, MOCK_AGENT_MAX_READS);
      for (const path of ["package.json", ...reviewable]) await source.readFile(path);
      console.log(`  ${info.label} @ ${info.ref}: ${files.length} blobs, read package.json, ${reviewable.join(", ")}`);
    },
  );
}

async function recordNotFound(token: string): Promise<GitHubFixture> {
  const target: ReviewTarget = { kind: "github_pr", owner: OWNER, repo: REPO, number: MISSING_PR_NUMBER };
  return record(
    token,
    target,
    `PR ${OWNER}/${REPO}#${MISSING_PR_NUMBER}, which does not exist: info -> 404 ` +
      "(recorded by scripts/record-github-fixtures.ts).",
    async (source) => {
      try {
        await source.info();
      } catch (error) {
        if (error instanceof SourceError && error.kind === "not_found") {
          console.log(`  ${OWNER}/${REPO}#${MISSING_PR_NUMBER}: not found, as expected`);
          return;
        }
        throw error;
      }
      throw new Error(`Expected ${OWNER}/${REPO}#${MISSING_PR_NUMBER} to be missing, but GitHub returned it.`);
    },
  );
}

async function main(): Promise<void> {
  const token = process.env.GITHUB_TOKEN?.trim() ?? "";
  if (token === "") {
    console.error(
      "GITHUB_TOKEN is not set. Set it to a GitHub token that can read public repositories, then run " +
        "`npm run fixtures:github` again.",
    );
    process.exit(1);
  }

  console.log(`Recording GitHub fixtures for ${OWNER}/${REPO}...`);
  const outputs: Record<string, GitHubFixture> = {
    "pr-1.json": await recordPullRequest(token),
    "repo.json": await recordRepository(token),
    "not-found.json": await recordNotFound(token),
  };

  // Check everything before writing anything: no token, no auth header, bounded size.
  const serialised = Object.entries(outputs).map(([name, fixture]) => [name, `${JSON.stringify(fixture, null, 2)}\n`]);
  let totalBytes = 0;
  for (const [name, text] of serialised) {
    if (text.includes(token)) throw new Error(`Refusing to write ${name}: it contains the GITHUB_TOKEN value.`);
    if (/authorization/i.test(text)) throw new Error(`Refusing to write ${name}: it mentions "authorization".`);
    totalBytes += Buffer.byteLength(text, "utf8");
  }
  if (totalBytes > MAX_TOTAL_BYTES) {
    throw new Error(`Refusing to write fixtures: ${totalBytes} bytes in total, over the ${MAX_TOTAL_BYTES} limit.`);
  }

  await mkdir(OUTPUT_DIR, { recursive: true });
  for (const [name, text] of serialised) {
    await writeFile(join(OUTPUT_DIR, name), text, "utf8");
    console.log(`Wrote ${join("src/core/github/__fixtures__", name)} (${Buffer.byteLength(text, "utf8")} bytes)`);
  }
  console.log(`Done: ${totalBytes} bytes in total.`);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Recording failed: ${message}`);
  process.exit(1);
});
