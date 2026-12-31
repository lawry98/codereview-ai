import { beforeEach, describe, expect, it } from "vitest";

import { SourceError } from "../errors";
import { createFakeUserApi, type FakeUserApi, installationJson, repositoryJson } from "./__fixtures__/user-api";
import userJson from "./__fixtures__/user-access.json";
import { createGitHubClient } from "./client";
import { appInstallUrl, isAppInstalledOn, listConnectedRepositories, listPullRequests, readPullRequest } from "./connected";
import { createFixtureFetch, type GitHubFixture } from "./fixtures";

const FIXTURE = userJson as GitHubFixture;
const HEAD = "a".repeat(40);
const TARGET = { owner: "acme", repo: "projects-api", number: 42 };

/** Whichever list the path is about. */
type Answer = { title: string; head: { sha: string }; base: { repo: Record<string, unknown> } }[] & {
  installations: { html_url: string }[];
  repositories: { name: string; owner: { login: string } }[];
};

/** The fixture with the bodies of its answers changed. */
function changed(change: (body: Answer, path: string) => void): typeof fetch {
  const entries = structuredClone(FIXTURE.entries);
  for (const { body, path } of entries) change(body as Answer, path);
  return createFixtureFetch({ ...FIXTURE, entries });
}

const recorded = (fetch = createFixtureFetch(FIXTURE)) => createGitHubClient({ fetch });
/** A client whose every request gets this answer. */
const answering = (status: number, body: unknown = {}, headers: Record<string, string> = {}) =>
  createGitHubClient({ fetch: async () => Response.json(body, { status, headers }) });

let api: FakeUserApi;
let requests: string[];
/** Answers before the fake does. */
let instead: (path: string) => Response | undefined;
const client = createGitHubClient({
  fetch: async (...args) => {
    const request = new Request(...args);
    const path = request.url.replace("https://api.github.com", "");
    requests.push(path);
    return instead(path) ?? (await api.answer(request)) ?? Response.json({ message: "Not Found" }, { status: 404 });
  },
});

beforeEach(() => {
  api = createFakeUserApi({ userOf: () => ({ id: 1, login: "mira-k" }), headSha: HEAD });
  requests = [];
  instead = () => undefined;
});

const repositories = (count: number, owner = "acme") =>
  Array.from({ length: count }, (_, index) => repositoryJson(`${owner}/r${index}`));

describe("listConnectedRepositories", () => {
  it("lists the public repositories, the last push first, and only counts the others", async () => {
    const result = await listConnectedRepositories(recorded());
    expect(result).toEqual({
      repositories: [
        { owner: "acme", name: "projects-api", description: null, pushedAt: "2026-12-28T10:00:00Z" },
        { owner: "acme", name: "web", description: "The shop, as customers see it.", pushedAt: "2026-12-24T08:30:00Z" },
        { owner: "mira-k", name: "dotfiles", description: null, pushedAt: null },
      ],
      // One private, one internal. The archived one is public and just not useful.
      hiddenPrivate: 2,
      truncated: false,
      installations: [
        {
          account: "acme",
          suspended: false,
          selectedOnly: false,
          manageUrl: "https://github.com/organizations/acme/settings/installations/11",
        },
        {
          account: "mira-k",
          suspended: false,
          selectedOnly: true,
          manageUrl: "https://github.com/settings/installations/12",
        },
        {
          account: "oldcorp",
          suspended: true,
          selectedOnly: false,
          manageUrl: "https://github.com/organizations/oldcorp/settings/installations/13",
        },
      ],
    });
    expect(JSON.stringify(result)).not.toMatch(/billing-secrets|handbook|Never show this/);
  });

  it.each([
    ["private", { private: true, visibility: "public" }],
    ["internal", { private: false, visibility: "internal" }],
    ["without a word about it", { private: undefined, visibility: undefined }],
    ["with something else in the field", { private: "false" }],
  ])("does not take a repository for public that is %s", async (_, overrides) => {
    api.repositories[7] = [repositoryJson("acme/hidden-name", overrides)];
    const result = await listConnectedRepositories(client);
    expect(result).toMatchObject({ repositories: [], hiddenPrivate: 1 });
    expect(JSON.stringify(result)).not.toContain("hidden-name");
  });

  it("reads several pages, and says when it did not read all", async () => {
    api.repositories[7] = repositories(230);
    expect(await listConnectedRepositories(client)).toMatchObject({ truncated: false, repositories: { length: 230 } });
    expect(requests.filter((path) => path.includes("/7/repositories"))).toHaveLength(3);

    api.repositories[7] = repositories(501);
    expect(await listConnectedRepositories(client)).toMatchObject({ truncated: true, repositories: { length: 500 } });
  });

  it("reads 20 installations at most, four at a time", async () => {
    api.installations = Array.from({ length: 23 }, (_, index) => installationJson(index + 1, `org${index}`));
    api.repositories = Object.fromEntries(api.installations.map(({ id }) => [id, repositories(1, `org${id}`)]));
    let running = 0;
    let most = 0;
    const answer = api.answer;
    api.answer = async (request) => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running -= 1;
      return answer(request);
    };
    const result = await listConnectedRepositories(client);
    expect(result).toMatchObject({ truncated: true, repositories: { length: 20 }, installations: { length: 23 } });
    expect(most).toBe(4);
  });

  it.each([
    ["refuses one organisation (single sign-on)", 403],
    ["does not know an installation any more", 404],
  ])("lists the others when GitHub %s", async (_, status) => {
    api.installations.push(installationJson(8, "strict"));
    instead = (path) => (path.includes("/8/") ? Response.json({ message: "No" }, { status }) : undefined);
    const result = await listConnectedRepositories(client);
    expect(result).toMatchObject({ truncated: true, repositories: [{ name: "projects-api" }] });
  });

  it.each([
    [401, {}, { kind: "auth", status: 401 }],
    [403, { "x-ratelimit-remaining": "0" }, { kind: "rate_limit" }],
    [429, { "retry-after": "60" }, { kind: "rate_limit" }],
    [500, {}, { kind: "unavailable" }],
  ])("fails as a whole when one list is answered with %i", async (status, headers, error) => {
    instead = (path) => (path.includes("/7/") ? Response.json({}, { status, headers }) : undefined);
    await expect(listConnectedRepositories(client)).rejects.toMatchObject(error);
  });

  it("has nothing to list without an installation", async () => {
    api.installations = [];
    expect(await listConnectedRepositories(client)).toEqual({
      repositories: [],
      hiddenPrivate: 0,
      truncated: false,
      installations: [],
    });
  });

  it("leaves out what GitHub did not send in the known form, and says that something is missing", async () => {
    const odd = recorded(
      changed((body, path) => {
        if (path.startsWith("/user/installations?")) body.installations[1].html_url = "https://evil.example/settings";
        if (path.includes("/11/")) {
          body.repositories[0].name = "../../web";
          body.repositories[4].owner.login = "acme/evil";
        }
      }),
    );
    const result = await listConnectedRepositories(odd);
    expect(result).toMatchObject({ repositories: [], truncated: true });
    expect(result.installations.map(({ account }) => account)).toEqual(["acme", "oldcorp"]);
    expect(JSON.stringify(result)).not.toContain("evil");
  });

  it.each([[null], ["text"], [{}], [{ total_count: 1, installations: "none" }]])(
    "fails for an answer that is no list: %j",
    async (body) => {
      await expect(listConnectedRepositories(answering(200, body))).rejects.toMatchObject({ kind: "unavailable" });
    },
  );
});

describe("isAppInstalledOn", () => {
  const ask = () => isAppInstalledOn(client, { owner: "Acme", repo: "Projects-API" });

  it("says yes for an installation on all repositories, in any letter case", async () => {
    expect(await ask()).toBe(true);
    expect(requests).toHaveLength(1);
  });

  it("looks through the selected ones, beyond what the page lists", async () => {
    api.installations = [installationJson(7, "acme", { repository_selection: "selected" })];
    api.repositories[7] = [...repositories(650), repositoryJson("acme/projects-api")];
    expect(await ask()).toBe(true);
    api.repositories[7].pop();
    expect(await ask()).toBe(false);
  });

  it("says no for a suspended one, for another account's, and without any", async () => {
    api.installations = [installationJson(7, "acme", { suspended_at: "2026-12-01T00:00:00Z" })];
    expect(await ask()).toBe(false);
    api.installations = [installationJson(7, "acme-corp")];
    expect(await ask()).toBe(false);
    api.installations = [];
    expect(await ask()).toBe(false);
  });
});

describe("listPullRequests", () => {
  const query = { owner: "acme", repo: "projects-api", state: "all" as const, page: 1 };

  it("lists a page with who, when, which commit and what became of it", async () => {
    const common = { updatedAt: "2026-12-28T09:00:00Z" };
    expect(await listPullRequests(recorded(), query)).toEqual({
      ok: true,
      hasMore: true,
      pulls: [
        {
          ...common,
          number: 418,
          title: "Rotate refresh tokens on every use",
          author: "mira-k",
          draft: false,
          state: "open",
          headSha: "1".repeat(40),
        },
        {
          ...common,
          number: 417,
          title: "Bump express from 4.21.0 to 4.21.2",
          author: "dependabot[bot]",
          draft: true,
          state: "open",
          headSha: "2".repeat(40),
        },
        {
          ...common,
          number: 415,
          title: "Paginate the project list",
          author: "ghost",
          draft: false,
          state: "merged",
          headSha: "3".repeat(40),
        },
        {
          ...common,
          number: 409,
          title: "Try another router",
          author: "mira-k",
          draft: false,
          state: "closed",
          headSha: "4".repeat(40),
        },
      ],
    });
  });

  it("sees the last page, and takes an empty one", async () => {
    const last = answering(200, [], { link: '<https://api.github.com/x?page=1>; rel="prev"' });
    expect(await listPullRequests(last, query)).toEqual({ ok: true, hasMore: false, pulls: [] });
  });

  it("makes one short line of a title, and has one for a title of nothing", async () => {
    const odd = recorded(
      changed((body, path) => {
        if (!path.includes("/pulls?")) return;
        body[0].title = "Fix\n\u202eevil\u0007 " + "x".repeat(400);
        body[1].title = " \n ";
      }),
    );
    const result = await listPullRequests(odd, query);
    if (!result.ok) throw new Error(result.code);
    expect(result.pulls[0].title).toMatch(/^Fix evil x+…$/);
    expect(result.pulls[0].title.length).toBeLessThanOrEqual(300);
    expect(result.pulls[1].title).toBe("Pull request 417");
  });

  it.each([
    ["private", { private: true, visibility: "private" }, "not_public"],
    ["internal", { visibility: "internal" }, "not_public"],
    ["not proven public", { private: undefined }, "not_public"],
    ["another repository after a rename", { full_name: "acme/new-name" }, "not_found"],
    ["private and renamed", { private: true, full_name: "acme/new-name" }, "not_public"],
  ])("gives nothing at all when one item is of a repository that is %s", async (_, repo, code) => {
    const mixed = recorded(
      changed((body, path) => {
        if (path.includes("/pulls?")) body[2].base.repo = { ...body[2].base.repo, ...repo };
      }),
    );
    expect(await listPullRequests(mixed, query)).toEqual({ ok: false, code });
  });

  it.each([
    [404, "not_found"],
    [403, "not_public"],
  ])("tells a refusal (%i) from a failure", async (status, code) => {
    expect(await listPullRequests(answering(status), query)).toEqual({ ok: false, code });
  });

  it("throws for everything that is not about the repository", async () => {
    await expect(listPullRequests(answering(401), query)).rejects.toMatchObject({ status: 401 });
    await expect(listPullRequests(answering(502), query)).rejects.toMatchObject({ kind: "unavailable" });
    const limited = answering(403, { message: "You have exceeded a secondary rate limit." });
    await expect(listPullRequests(limited, query)).rejects.toMatchObject({ kind: "rate_limit" });
    for (const headSha of ["", "HEAD", "../../x", "A".repeat(40)]) {
      const odd = recorded(
        changed((body, path) => {
          if (path.includes("/pulls?")) body[0].head.sha = headSha;
        }),
      );
      await expect(listPullRequests(odd, query)).rejects.toBeInstanceOf(SourceError);
    }
  });
});

describe("readPullRequest", () => {
  const read = (from = client) => readPullRequest(from, TARGET);

  it("gives the newest commit of a pull request on a public repository", async () => {
    api.pull.base.repo.full_name = "Acme/Projects-API";
    expect(await read()).toEqual({ ok: true, headSha: HEAD });
  });

  it("names the new place of a public repository only", async () => {
    api.pull.base.repo.full_name = "newcorp/projects-api";
    expect(await read()).toEqual({ ok: false, code: "moved", movedTo: "newcorp/projects-api" });
    for (const repo of [{ private: true }, { visibility: "internal" }, { private: null }]) {
      api.pull.base.repo = { full_name: "newcorp/projects-api", private: false, visibility: "public", ...repo };
      expect(await read()).toEqual({ ok: false, code: "not_public" });
    }
  });

  it.each(["newcorp", "newcorp/a/b", "new corp/x", "newcorp/..", "/x", "<b>/x"])(
    "does not pass on %j as a name",
    async (fullName) => {
      api.pull.base.repo.full_name = fullName;
      expect(await read()).toEqual({ ok: false, code: "moved", movedTo: null });
    },
  );

  it("cannot read one that is gone or closed off, and throws for the rest", async () => {
    for (const status of [403, 404, 410]) {
      expect(await read(answering(status))).toEqual({ ok: false, code: "cannot_read" });
    }
    await expect(read(answering(401))).rejects.toMatchObject({ status: 401 });
    await expect(read(answering(200, { head: { sha: HEAD } }))).rejects.toMatchObject({ kind: "unavailable" });
  });

  it("stops with the signal", async () => {
    const reason = new Error("gone");
    await expect(readPullRequest(client, TARGET, { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
  });
});

it("knows where the App is installed from", () => {
  expect(appInstallUrl("codereview-ai")).toBe("https://github.com/apps/codereview-ai/installations/new");
  expect(appInstallUrl(null)).toBeNull();
});
