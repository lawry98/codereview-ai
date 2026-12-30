/**
 * GitHub, as far as this app uses it, on 127.0.0.1: the REST API for the server under test (through `preload.mjs`), and
 * the pages of github.com for the browser (over TLS, with a certificate made for the run).
 *
 * Every endpoint is one entry of a route table, `{ host, method, path, handle }`, with `:name` for one path segment and
 * `*name` for the rest. More of GitHub (a sign-in page, tokens, installations, reviews) is one more table, passed in as
 * `routes`; its state goes into `state`, where the scenarios and `GET /__state` can see it.
 *
 * It answers as GitHub does where the app can tell the difference: 404 for what does not exist and for what is private,
 * 403 for a repository behind single sign-on, pages of files, no `patch` for binary and very large files. It keeps a log
 * of all requests. Anything that would write to GitHub and has no route is refused and logged as such.
 */
import http from "node:http";
import https from "node:https";

import { createHash } from "node:crypto";

import { ALL_REPOSITORIES } from "./accounts.mjs";
import { DEFAULT_PULL, DEFAULT_REPOSITORY } from "./fake-sign-in.mjs";
import { listenOnFreePort, readBody } from "./lib/http.mjs";

const API = "api.github.com";
const PAGES = "github.com";

const json = (status, body, headers = {}) => ({
  status,
  headers: { "content-type": "application/json; charset=utf-8", ...headers },
  body: JSON.stringify(body),
});
const notFound = () => json(404, { message: "Not Found", documentation_url: "https://docs.github.com/rest", status: "404" });

/** Turns `/repos/:owner/contents/*path` into an expression over the path as it was sent, still encoded. */
function compile(pattern) {
  const names = [];
  const source = pattern
    .split("/")
    .map((segment) => {
      if (/^[:*]/.test(segment)) names.push(segment.slice(1));
      if (segment.startsWith(":")) return "([^/]+)";
      if (segment.startsWith("*")) return "(.+)";
      return segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("/");
  const expression = new RegExp(`^${source}$`);
  return (path) => {
    const match = expression.exec(path);
    if (match === null) return null;
    return Object.fromEntries(names.map((name, index) => [name, decodeURIComponent(match[index + 1])]));
  };
}

/** The read-only part of the REST API. */
function readRoutes() {
  const get = (path, answer) => ({
    host: API,
    method: "GET",
    path,
    handle(request) {
      const { repository } = request;
      // What a token could read is not the question: the app must stop at `private` anyway.
      if (repository === null) return notFound();
      if (repository.visibility === "forbidden") {
        return json(403, { message: "Resource protected by organization SAML enforcement.", status: "403" });
      }
      return answer(repository, request);
    },
  });
  const withPull = (answer) => (repository, request) =>
    request.pull === null ? notFound() : answer(repository, request.pull, request);

  return [
    get("/repos/:owner/:repo", (repository) => json(200, repositoryBody(repository))),
    get("/repos/:owner/:repo/pulls", (repository, { query, viewPull }) => {
      const wanted = query.get("state") ?? "open";
      const pulls = repository.pulls
        .filter(({ state }) => wanted === "all" || state === wanted)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      const { items, link } = pageOf(pulls, query, `/repos/${repository.owner}/${repository.name}/pulls`);
      return json(200, items.map((pull) => pullBody(repository, viewPull(repository, pull))), link);
    }),
    get(
      "/repos/:owner/:repo/pulls/:number",
      withPull((repository, pull) => json(200, pullBody(repository, pull))),
    ),
    get(
      "/repos/:owner/:repo/pulls/:number/files",
      withPull((repository, pull, { query }) => {
        return json(200, pageOf(pull.files, query).items);
      }),
    ),
    get(
      "/repos/:owner/:repo/pulls/:number/reviews",
      withPull((repository, pull, { query, postedReviews }) => {
        const own = postedReviews(`${repository.owner}/${repository.name}`, pull.number);
        return json(200, pageOf(own, query).items);
      }),
    ),
    get("/repos/:owner/:repo/commits/*ref", (repository, { params, headers }) => {
      const sha = [repository.defaultBranch, repository.mainSha].includes(params.ref) ? repository.mainSha : null;
      if (sha === null) return json(422, { message: `No commit found for SHA: ${params.ref}`, status: "422" });
      if (/\bsha\b/.test(headers.accept ?? "")) {
        return { status: 200, headers: { "content-type": "application/vnd.github.v3.sha; charset=utf-8" }, body: sha };
      }
      return json(200, { sha });
    }),
    get("/repos/:owner/:repo/git/trees/:sha", (repository, { params }) => {
      const files = repository.commits.get(params.sha);
      if (files === undefined) return notFound();
      const tree = [...files].map(([path, { size }]) => ({ path, mode: "100644", type: "blob", size }));
      return json(200, { sha: params.sha, tree, truncated: false });
    }),
    get("/repos/:owner/:repo/contents/*path", (repository, { params, query }) => {
      const file = repository.commits.get(query.get("ref") ?? repository.mainSha)?.get(params.path);
      if (file === undefined) return notFound();
      const type = "application/vnd.github.v3.raw; charset=utf-8";
      return { status: 200, headers: { "content-type": type }, body: file.text ?? Buffer.from([0, 1, 2, 3]) };
    }),
  ];
}

/** One page of a list, with the `link` header that names the next one. */
function pageOf(all, query, path = "") {
  const size = Math.min(Number(query.get("per_page") ?? 30), 100);
  const page = Number(query.get("page") ?? 1);
  const next = new URLSearchParams([...query].filter(([name]) => name !== "page").concat([["page", String(page + 1)]]));
  const link = page * size < all.length ? { link: `<https://${API}${path}?${next}>; rel="next"` } : {};
  return { items: all.slice((page - 1) * size, page * size), link };
}

function repositoryBody({ owner, name, description, visibility, defaultBranch, pushedAt }) {
  return {
    full_name: `${owner}/${name}`,
    name,
    owner: { login: owner },
    private: visibility !== "public",
    visibility,
    description,
    default_branch: defaultBranch,
    pushed_at: pushedAt,
    archived: false,
    disabled: false,
    html_url: `https://github.com/${owner}/${name}`,
  };
}

function pullBody(repository, { number, title, body, author, draft, state, mergedAt, updatedAt, headSha, baseSha, files }) {
  const { owner, name } = repository;
  return {
    number,
    state,
    draft,
    title,
    body,
    user: { login: author },
    merged_at: mergedAt,
    updated_at: updatedAt,
    html_url: `https://github.com/${owner}/${name}/pull/${number}`,
    head: { ref: "change", sha: headSha, repo: repositoryBody(repository) },
    base: { ref: repository.defaultBranch, sha: baseSha, repo: repositoryBody(repository) },
    changed_files: files.length,
  };
}

/** Any page of github.com: it says which address was opened, so a link can be followed to its end. */
const PAGE_ROUTES = [
  {
    host: PAGES,
    method: "GET",
    path: "/*rest",
    handle: ({ url }) => ({
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
      body: `<!doctype html><title>Fake GitHub</title><h1>Fake GitHub</h1><p id="path">${escapeHtml(url.pathname)}</p>`,
    }),
  },
];

const escapeHtml = (text) => text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

/**
 * Starts it. `tls` is `{ key, cert }` for the pages. `routes` come before the ones above, so they can replace them;
 * `signIn` (from `fake-sign-in.mjs`) brings its own and says who a request is from.
 *
 * The result: `apiUrl` (plain HTTP, what the server under test is pointed at), `pagesPort` (TLS, for the browser),
 * `state`, `hold(test)` to keep requests waiting, `control` for more addresses under `/__`, and `close()`.
 */
export async function startFakeGitHub({ tls, routes = [], repositories = ALL_REPOSITORIES, signIn = null }) {
  const switches = signIn?.switches ?? new Map();
  const state = {
    /** `{ host, method, path, authorization, status }`, oldest first. `authorization`: null, `app`, a login or `unknown`. */
    requests: [],
    /** Requests that would have changed something on GitHub and that no route allows. */
    refusedWrites: [],
    /** Reads that no route knows. */
    unknownReads: [],
    /** What `preload.mjs` reports from inside the server. */
    guard: { listening: [], refused: [] },
  };
  const holds = new Set();
  const control = new Map();

  const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  const nameOf = ({ owner, name }) => `${owner}/${name}`;
  /** A switch that names a repository, `storefront` when it names none. */
  const isSwitched = (name, repository) =>
    switches.has(name) && same(switches.get(name) || DEFAULT_REPOSITORY, nameOf(repository));

  function findRepository(owner, name) {
    const found = repositories.find((repository) => same(repository.owner, owner) && same(repository.name, name));
    if (found === undefined) {
      const old = repositories.find((repository) => isSwitched("renamed", repository) && same(`${nameOf(repository)}-new`, `${owner}/${name}`));
      return old === undefined ? null : { ...old, name: `${old.name}-new` };
    }
    if (isSwitched("gone", found)) return null;
    return isSwitched("private", found) ? { ...found, visibility: "private" } : found;
  }

  /** The pull request as it is now: with another head after `new-commit`. */
  function viewPull(repository, pull) {
    if (!switches.has("new-commit") || !same(switches.get("new-commit") || DEFAULT_PULL, `${nameOf(repository)}#${pull.number}`)) return pull;
    const headSha = createHash("sha1").update(`next ${pull.headSha}`).digest("hex");
    repository.commits.set(headSha, repository.commits.get(pull.headSha));
    return { ...pull, headSha };
  }

  const table = [...routes, ...(signIn?.routes ?? []), ...readRoutes(), ...PAGE_ROUTES].map((route) => ({
    ...route,
    match: compile(route.path),
  }));

  async function answer(host, request, url, body) {
    const { authorization } = request.headers;
    const login = signIn === null ? (authorization === undefined ? null : undefined) : signIn.loginOf(authorization);
    const isApp = authorization?.startsWith("Basic ") === true;
    const entry = {
      host,
      method: request.method,
      path: url.pathname + url.search,
      authorization: isApp ? "app" : login === undefined ? "unknown" : login,
      status: 0,
    };
    state.requests.push(entry);
    for (const hold of [...holds]) if (hold.test(entry)) await hold.released;

    let result = (await signIn?.trouble({ host, login, path: url.pathname })) ?? undefined;
    if (result === undefined) result = await route({ host, request, url, body, login, entry });
    entry.status = result.status ?? 0;
    return result;
  }

  async function route({ host, request, url, body, login, entry }) {
    for (const { host: routeHost, method, match, handle } of table) {
      if (routeHost !== host || method !== request.method) continue;
      const params = match(url.pathname);
      if (params === null) continue;
      const repository = params.repo === undefined ? null : findRepository(params.owner, params.repo);
      if (repository !== null && isSwitched("renamed", repository)) {
        const path = url.pathname.replace(`/${params.repo}`, `/${params.repo}-new`);
        return { status: request.method === "GET" ? 301 : 307, headers: { location: `/${host}${path}${url.search}` }, body: "" };
      }
      const pull = repository?.pulls.find(({ number }) => String(number) === params.number) ?? null;
      return handle({
        params,
        url,
        query: url.searchParams,
        headers: request.headers,
        body,
        login,
        state,
        repository,
        pull: pull === null ? null : viewPull(repository, pull),
        findRepository,
        viewPull,
        describeRepository: repositoryBody,
        postedReviews: (name, number) =>
          (signIn?.state.reviews ?? []).filter((review) => review.repository === name && review.number === number).map(signIn?.reviewBody),
      });
    }
    if (request.method === "GET" || request.method === "HEAD") state.unknownReads.push(`${host}${entry.path}`);
    else state.refusedWrites.push(`${entry.method} ${host}${entry.path}`);
    return notFound();
  }

  control.set("/__state", () => json(200, { ...state, ...signIn?.state, switches: Object.fromEntries(switches) }));
  control.set("/__guard", ({ body }) => {
    const { kind, ...entry } = JSON.parse(body);
    (kind === "refused" ? state.guard.refused : state.guard.listening).push(entry);
    return json(200, {});
  });

  /** `host` is fixed for the TLS server; the plain one takes it from the first path segment, as `preload.mjs` sends it. */
  const listener = (host) => async (request, response) => {
    let result;
    try {
      const body = await readBody(request);
      const url = new URL(request.url, `http://${API}`);
      if (host !== undefined) {
        result = await answer(host, request, url, body);
      } else if (url.pathname.startsWith("/__")) {
        result = (await control.get(url.pathname)?.({ url, query: url.searchParams, body })) ?? notFound();
      } else {
        const [, name] = url.pathname.split("/", 2);
        url.pathname = url.pathname.slice(name.length + 1) || "/";
        result = [API, PAGES].includes(name) ? await answer(name, request, url, body) : notFound();
      }
    } catch (error) {
      result = json(500, { message: `Fake GitHub failed: ${error.message}` });
    }
    if (result.drop) {
      request.socket.destroy();
      return;
    }
    response.writeHead(result.status, result.headers);
    response.end(result.body);
  };

  const api = http.createServer(listener());
  const pages = https.createServer(tls, listener(PAGES));
  const [apiPort, pagesPort] = await Promise.all([api, pages].map(listenOnFreePort));

  return {
    apiUrl: `http://127.0.0.1:${apiPort}`,
    pagesPort,
    state,
    signIn,
    control,
    /** Requests that pass `test` wait until the returned function is called. */
    hold(test) {
      let release;
      const hold = { test, released: new Promise((resolve) => (release = resolve)) };
      holds.add(hold);
      return () => {
        holds.delete(hold);
        release();
      };
    },
    async close() {
      await Promise.all(
        [api, pages].map((server) => {
          server.closeAllConnections();
          return new Promise((resolve) => server.close(resolve));
        }),
      );
    },
  };
}
