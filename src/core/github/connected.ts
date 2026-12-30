/**
 * What a signed-in person can choose from, read with their own GitHub token: the public repositories that the App is
 * installed on, and the pull requests of one of them.
 *
 * That token can also read private code, and this version works with public repositories only. So a repository counts as
 * public only when GitHub says so in the answer that is used, never because it did before. Of the others, no more than
 * their number leaves the server.
 *
 * Every answer is checked before it is used. Every function throws what `toSourceError` makes of a failed request; a 401
 * keeps its status, so `withUserClient` can refresh the token and start again.
 */
import { z } from "zod";

import { SourceError } from "../errors";
import { shortLine } from "../review/title";
import { GITHUB_OWNER_PATTERN, isValidGitHubRepoName, MAX_PR_NUMBER } from "../source/types";
import { type GitHubClient, toSourceError } from "./client";

/** Installations whose repositories are read, how many at a time, and how far each list is read. */
const MAX_INSTALLATIONS = 20;
const INSTALLATIONS_AT_ONCE = 4;
const MAX_REPOSITORY_PAGES = 5;
/** To find one repository, where stopping early would give a wrong answer. */
const MAX_LOOKUP_PAGES = 20;
const PAGE_SIZE = 100;

/** Pull requests in one answer. */
export const PULLS_PAGE_SIZE = 50;

const MAX_DESCRIPTION_CHARS = 300;
const MAX_PULL_TITLE_CHARS = 300;

export interface ConnectedRepository {
  owner: string;
  name: string;
  description: string | null;
  /** ISO 8601. */
  pushedAt: string | null;
}

export interface Installation {
  account: string;
  suspended: boolean;
  /** The App was given some repositories, not all of them. */
  selectedOnly: boolean;
  manageUrl: string;
}

export interface ConnectedRepositories {
  /** Public ones, the last push first. */
  repositories: ConnectedRepository[];
  /** How many more are connected but not public. */
  hiddenPrivate: number;
  /** There are more than were read, or GitHub refused to list some. */
  truncated: boolean;
  installations: Installation[];
}

interface CallOptions {
  signal?: AbortSignal;
}

/* ---- Answers of GitHub --------------------------------------------------------------------------------------------- */

const time = z.iso.datetime({ offset: true });
const count = z.number().int().nonnegative();
const login = z.string().regex(GITHUB_OWNER_PATTERN);
const githubUrl = z.url().startsWith("https://github.com/").max(2_000);
/** Git writes commit ids in lower case: 40 hex digits, or 64 in a SHA-256 repository. */
const commitId = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);

/** The fields that say who can read a repository. Whatever they hold, they only ever prove that it is public. */
const access = { private: z.unknown().optional(), visibility: z.unknown().optional() };

const InstallationSchema = z.object({
  id: z.number().int().positive(),
  account: z.object({ login: z.string().min(1).max(100) }),
  repository_selection: z.string(),
  suspended_at: z.string().nullish(),
  html_url: githubUrl,
});
const InstallationsSchema = z.object({ total_count: count, installations: z.array(z.unknown()) });

const RepositoriesSchema = z.object({ total_count: count, repositories: z.array(z.looseObject(access)) });
const RepositorySchema = z.object({
  owner: z.object({ login }),
  name: z.string().refine(isValidGitHubRepoName),
  description: z.string().nullish(),
  pushed_at: time.nullish(),
  archived: z.boolean().optional(),
  disabled: z.boolean().optional(),
});

const BaseSchema = z.object({ repo: z.object({ full_name: z.string(), ...access }) });

const PullListSchema = z.array(
  z.object({
    number: z.number().int().positive().max(MAX_PR_NUMBER),
    title: z.string(),
    /** Null for an account that was deleted. */
    user: z.object({ login: z.string().min(1).max(100) }).nullish(),
    draft: z.boolean().optional(),
    state: z.enum(["open", "closed"]),
    merged_at: z.string().nullish(),
    updated_at: time,
    head: z.object({ sha: commitId }),
    base: BaseSchema,
  }),
);

const PullSchema = z.object({ head: z.object({ sha: commitId }), base: BaseSchema });

/** Public in every field that GitHub sends. An `internal` repository is not. The rule of `createGitHubSource`. */
function isPublic(repository: { private?: unknown; visibility?: unknown }): boolean {
  const { visibility } = repository;
  return repository.private === false && (visibility === undefined || visibility === "public");
}

/** One request and its checked answer. */
async function ask<T, R extends { data: unknown }>(
  schema: z.ZodType<T>,
  { signal }: CallOptions,
  request: (options: { signal?: AbortSignal }) => Promise<R>,
): Promise<{ value: T; response: R }> {
  signal?.throwIfAborted();
  let response: R;
  try {
    response = await request({ signal });
  } catch (error) {
    throw toSourceError(error, { authenticated: true, signal });
  }
  const result = schema.safeParse(response.data);
  if (!result.success) {
    throw new SourceError("unavailable", "GitHub returned an unexpected response.", { retryable: false });
  }
  return { value: result.data, response };
}

/* ---- Repositories -------------------------------------------------------------------------------------------------- */

type InstallationRecord = z.infer<typeof InstallationSchema>;

async function readInstallations(
  client: GitHubClient,
  options: CallOptions,
): Promise<{ installations: InstallationRecord[]; complete: boolean }> {
  const { value } = await ask(InstallationsSchema, options, (request) =>
    client.apps.listInstallationsForAuthenticatedUser({ per_page: PAGE_SIZE, request }),
  );
  const parsed = value.installations.map((item) => InstallationSchema.safeParse(item));
  const installations = parsed.flatMap((item) => (item.success ? [item.data] : []));
  return { installations, complete: installations.length >= value.total_count };
}

/** The repositories of one installation that the person can reach, page by page. The last page says if it was all. */
async function* readRepositories(
  client: GitHubClient,
  installationId: number,
  maxPages: number,
  options: CallOptions,
): AsyncGenerator<{ repositories: Record<string, unknown>[]; complete: boolean }> {
  let seen = 0;
  for (let page = 1; page <= maxPages; page += 1) {
    const { value } = await ask(RepositoriesSchema, options, (request) =>
      client.apps.listInstallationReposForAuthenticatedUser({
        installation_id: installationId,
        per_page: PAGE_SIZE,
        page,
        request,
      }),
    );
    seen += value.repositories.length;
    const complete = seen >= value.total_count;
    yield { repositories: value.repositories, complete };
    if (complete || value.repositories.length === 0) return;
  }
}

/** The public repositories that the App is installed on and that the person has access to. */
export async function listConnectedRepositories(
  client: GitHubClient,
  options: CallOptions = {},
): Promise<ConnectedRepositories> {
  const { installations, complete } = await readInstallations(client, options);
  // GitHub lists nothing for a suspended one.
  const active = installations.filter((installation) => !installation.suspended_at);
  const found = new Map<string, ConnectedRepository>();
  let hiddenPrivate = 0;
  let truncated = !complete || active.length > MAX_INSTALLATIONS;

  async function readAll({ id }: InstallationRecord): Promise<void> {
    let isComplete = false;
    try {
      for await (const page of readRepositories(client, id, MAX_REPOSITORY_PAGES, options)) {
        isComplete = page.complete;
        for (const item of page.repositories) {
          if (!isPublic(item)) {
            hiddenPrivate += 1;
            continue;
          }
          const repository = RepositorySchema.safeParse(item);
          if (!repository.success) {
            truncated = true;
            continue;
          }
          const { owner, name, description, pushed_at: pushedAt, archived, disabled } = repository.data;
          if (archived || disabled) continue;
          found.set(`${owner.login}/${name}`.toLowerCase(), {
            owner: owner.login,
            name,
            description: shortLine(description ?? "", MAX_DESCRIPTION_CHARS) || null,
            pushedAt: pushedAt ?? null,
          });
        }
      }
    } catch (error) {
      // One organisation can want its single sign-on first, or be gone since the list was read. The others still count.
      if (!isRefused(error)) throw error;
    }
    if (!isComplete) truncated = true;
  }

  const queue = active.slice(0, MAX_INSTALLATIONS);
  await Promise.all(
    Array.from({ length: INSTALLATIONS_AT_ONCE }, async () => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) await readAll(next);
    }),
  );

  return {
    repositories: [...found.values()].sort(byLastPush),
    hiddenPrivate,
    truncated,
    installations: installations.map((installation) => ({
      account: installation.account.login,
      suspended: Boolean(installation.suspended_at),
      selectedOnly: installation.repository_selection !== "all",
      manageUrl: installation.html_url,
    })),
  };
}

/** GitHub said no to this request alone: neither the token nor the limit is the reason. */
function isRefused(error: unknown): boolean {
  if (!(error instanceof SourceError)) return false;
  return error.kind === "not_found" || (error.kind === "auth" && error.status === 403);
}

function byLastPush(a: ConnectedRepository, b: ConnectedRepository): number {
  const time = (repository: ConnectedRepository) => (repository.pushedAt === null ? 0 : Date.parse(repository.pushedAt));
  return time(b) - time(a) || (`${a.owner}/${a.name}` < `${b.owner}/${b.name}` ? -1 : 1);
}

/** Whether the App is installed on this repository, and the person has access to that installation. */
export async function isAppInstalledOn(
  client: GitHubClient,
  { owner, repo }: { owner: string; repo: string },
  options: CallOptions = {},
): Promise<boolean> {
  const { installations } = await readInstallations(client, options);
  const isSame = (a: unknown, b: string) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();
  const installation = installations.find(({ account }) => isSame(account.login, owner));
  if (installation === undefined || installation.suspended_at) return false;
  if (installation.repository_selection === "all") return true;
  for await (const { repositories } of readRepositories(client, installation.id, MAX_LOOKUP_PAGES, options)) {
    if (repositories.some(({ full_name: name }) => isSame(name, `${owner}/${repo}`))) return true;
  }
  return false;
}

/** Where a person installs the App or changes its repositories. Null when the server does not know the App's name. */
export function appInstallUrl(appSlug: string | null): string | null {
  return appSlug === null ? null : `https://github.com/apps/${encodeURIComponent(appSlug)}/installations/new`;
}

/* ---- Pull requests ------------------------------------------------------------------------------------------------- */

export interface ListedPullRequest {
  number: number;
  title: string;
  author: string;
  draft: boolean;
  state: "open" | "closed" | "merged";
  /** ISO 8601. */
  updatedAt: string;
  headSha: string;
}

export type PullRequestList =
  | { ok: true; pulls: ListedPullRequest[]; hasMore: boolean }
  /** `not_found`: there is no such repository any more, or it has another name by now. */
  | { ok: false; code: "not_public" | "not_found" };

/** One page of a repository's pull requests, the last updated first. */
export async function listPullRequests(
  client: GitHubClient,
  query: { owner: string; repo: string; state: "open" | "closed" | "all"; page: number },
  options: CallOptions = {},
): Promise<PullRequestList> {
  const { owner, repo, state, page } = query;
  let answer;
  try {
    answer = await ask(PullListSchema, options, (request) =>
      client.pulls.list({
        owner,
        repo,
        state,
        sort: "updated",
        direction: "desc",
        per_page: PULLS_PAGE_SIZE,
        page,
        request,
      }),
    );
  } catch (error) {
    if (!isRefused(error)) throw error;
    return { ok: false, code: (error as SourceError).kind === "not_found" ? "not_found" : "not_public" };
  }
  const { value: pulls, response } = answer;
  if (!pulls.every(({ base }) => isPublic(base.repo))) return { ok: false, code: "not_public" };
  if (!pulls.every(({ base }) => isNamed(base.repo, owner, repo))) return { ok: false, code: "not_found" };
  return {
    ok: true,
    hasMore: /\brel="next"/.test(response.headers.link ?? ""),
    pulls: pulls.map((pull) => ({
      number: pull.number,
      title: shortLine(pull.title, MAX_PULL_TITLE_CHARS) || `Pull request ${pull.number}`,
      // The name GitHub itself shows for a deleted account.
      author: pull.user?.login ?? "ghost",
      draft: pull.draft ?? false,
      state: pull.merged_at ? "merged" : pull.state,
      updatedAt: pull.updated_at,
      headSha: pull.head.sha,
    })),
  };
}

/** GitHub answers for the old name of a repository too, so the answer has to say which one it is about. */
function isNamed(repository: { full_name: string }, owner: string, repo: string): boolean {
  return repository.full_name.toLowerCase() === `${owner}/${repo}`.toLowerCase();
}

export type PullRequestState =
  | { ok: true; headSha: string }
  | { ok: false; code: "not_public" | "cannot_read" }
  /** `movedTo` is the new `owner/repo`. It is only told for a public repository. */
  | { ok: false; code: "moved"; movedTo: string | null };

/** The newest commit of a pull request, if its repository is public and still has this name. */
export async function readPullRequest(
  client: GitHubClient,
  { owner, repo, number }: { owner: string; repo: string; number: number },
  options: CallOptions = {},
): Promise<PullRequestState> {
  let pull;
  try {
    ({ value: pull } = await ask(PullSchema, options, (request) =>
      client.pulls.get({ owner, repo, pull_number: number, request }),
    ));
  } catch (error) {
    if (!isRefused(error)) throw error;
    return { ok: false, code: "cannot_read" };
  }
  const { base, head } = pull;
  if (!isPublic(base.repo)) return { ok: false, code: "not_public" };
  if (!isNamed(base.repo, owner, repo)) return { ok: false, code: "moved", movedTo: asRepositoryName(base.repo.full_name) };
  return { ok: true, headSha: head.sha };
}

function asRepositoryName(fullName: string): string | null {
  const [owner, name, ...rest] = fullName.split("/");
  const isValid = GITHUB_OWNER_PATTERN.test(owner) && name !== undefined && isValidGitHubRepoName(name);
  return isValid && rest.length === 0 ? fullName : null;
}
