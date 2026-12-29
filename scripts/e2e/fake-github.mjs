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

import { REPOSITORIES } from "./fixtures.mjs";

const API = "api.github.com";
const PAGES = "github.com";
const MAX_BODY_BYTES = 2 * 1024 * 1024;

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
function readRoutes({ findRepository }) {
  const get = (path, answer) => ({
    host: API,
    method: "GET",
    path,
    handle(request) {
      const { owner, repo } = request.params;
      const repository = findRepository(owner, repo);
      // What a token could read is not the question: the harness has none, and the app must stop at `private` anyway.
      if (repository === null) return notFound();
      if (repository.visibility === "forbidden") {
        return json(403, { message: "Resource protected by organization SAML enforcement.", status: "403" });
      }
      return answer(repository, request);
    },
  });
  const withPull = (answer) => (repository, request) => {
    const pull = repository.pulls.find(({ number }) => String(number) === request.params.number);
    return pull === undefined ? notFound() : answer(repository, pull, request);
  };

  return [
    get("/repos/:owner/:repo", (repository) => json(200, repositoryBody(repository))),
    get(
      "/repos/:owner/:repo/pulls/:number",
      withPull((repository, pull) => json(200, pullBody(repository, pull))),
    ),
    get(
      "/repos/:owner/:repo/pulls/:number/files",
      withPull((repository, pull, { query }) => {
        const perPage = Math.min(Number(query.get("per_page") ?? 30), 100);
        const page = Number(query.get("page") ?? 1);
        return json(200, pull.files.slice((page - 1) * perPage, page * perPage));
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

function repositoryBody({ owner, name, description, visibility, defaultBranch }) {
  return {
    full_name: `${owner}/${name}`,
    name,
    owner: { login: owner },
    private: visibility !== "public",
    visibility,
    description,
    default_branch: defaultBranch,
    html_url: `https://github.com/${owner}/${name}`,
  };
}

function pullBody(repository, { number, title, body, headSha, baseSha, files }) {
  const { owner, name } = repository;
  return {
    number,
    state: "open",
    draft: false,
    title,
    body,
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
 * Starts it. `tls` is `{ key, cert }` for the pages. `routes` come before the ones above, so they can replace them.
 *
 * The result: `apiUrl` (plain HTTP, what the server under test is pointed at), `pagesPort` (TLS, for the browser),
 * `state`, `hold(test)` to keep requests waiting, and `close()`.
 */
export async function startFakeGitHub({ tls, routes = [], repositories = REPOSITORIES }) {
  const state = {
    /** `{ host, method, path, authorization, status }`, oldest first. `authorization` says only whether there was one. */
    requests: [],
    /** Requests that would have changed something on GitHub and that no route allows. */
    refusedWrites: [],
    /** What `preload.mjs` reports from inside the server. */
    guard: { listening: [], refused: [] },
  };
  const holds = new Set();

  const findRepository = (owner, name) =>
    repositories.find(
      (repository) =>
        repository.owner.toLowerCase() === String(owner).toLowerCase() &&
        repository.name.toLowerCase() === String(name).toLowerCase(),
    ) ?? null;
  const table = [...routes, ...readRoutes({ findRepository }), ...PAGE_ROUTES].map((route) => ({
    ...route,
    match: compile(route.path),
  }));

  async function answer(host, request, url, body) {
    const entry = {
      host,
      method: request.method,
      path: url.pathname + url.search,
      authorization: request.headers.authorization !== undefined,
      status: 0,
    };
    state.requests.push(entry);
    for (const hold of [...holds]) if (hold.test(entry)) await hold.released;

    let result;
    for (const route of table) {
      if (route.host !== host || route.method !== request.method) continue;
      const params = route.match(url.pathname);
      if (params === null) continue;
      result = await route.handle({ params, url, query: url.searchParams, headers: request.headers, body, state, findRepository });
      break;
    }
    if (result === undefined) {
      if (request.method !== "GET" && request.method !== "HEAD") state.refusedWrites.push(`${entry.method} ${host}${entry.path}`);
      result = notFound();
    }
    entry.status = result.status;
    return result;
  }

  async function control(request, url, body) {
    if (url.pathname === "/__state") return json(200, state);
    if (url.pathname === "/__guard" && request.method === "POST") {
      const { kind, ...entry } = JSON.parse(body);
      (kind === "refused" ? state.guard.refused : state.guard.listening).push(entry);
      return json(200, {});
    }
    return notFound();
  }

  /** `host` is fixed for the TLS server; the plain one takes it from the first path segment, as `preload.mjs` sends it. */
  const listener = (host) => async (request, response) => {
    let result;
    try {
      const body = await readBody(request);
      const url = new URL(request.url, `http://${API}`);
      if (host !== undefined) {
        result = await answer(host, request, url, body);
      } else if (url.pathname.startsWith("/__")) {
        result = await control(request, url, body);
      } else {
        const [, name] = url.pathname.split("/", 2);
        url.pathname = url.pathname.slice(name.length + 1) || "/";
        result = [API, PAGES].includes(name) ? await answer(name, request, url, body) : notFound();
      }
    } catch (error) {
      result = json(500, { message: `Fake GitHub failed: ${error.message}` });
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

function listenOnFreePort(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error("the request body is too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
