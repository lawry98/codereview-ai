/**
 * The part of the fake GitHub that knows who somebody is: the page that asks for access, tokens, installations, lists of
 * pull requests and reviews that are posted. `switches` make it answer as GitHub does on a bad day.
 *
 * | Switch | Effect |
 * | --- | --- |
 * | `no-installation`, `only-private` | what the signed-in person has connected |
 * | `private`, `gone`, `renamed` = `owner/repo` | what happened to a repository |
 * | `new-commit` = `owner/repo#1` | the pull request has another head |
 * | `token-refused` | every user token is refused, and so is every refresh |
 * | `rate-limit`, `down`, `slow` = milliseconds | every request that carries a user token |
 * | `revoke-fails` | access is not taken back |
 * | `post` = 307, 401, 403, 404, 422, 429, 500, `drop`, `slow` | the answer to a review that is posted; nothing is stored |
 * | `post` = `500-stored`, `drop-stored` | the review is stored, but the answer is lost |
 */
import { createHash, randomBytes } from "node:crypto";

import { INSTALLATIONS, USERS } from "./accounts.mjs";

const API = "api.github.com";
const PAGES = "github.com";
const EIGHT_HOURS = 8 * 60 * 60;
const SIX_MONTHS = 184 * 24 * 60 * 60;

const random = (prefix = "", bytes = 20) => prefix + randomBytes(bytes).toString("hex");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
const json = (status, body, headers = {}) => ({
  status,
  headers: { "content-type": "application/json; charset=utf-8", ...headers },
  body: status === 204 ? "" : JSON.stringify(body),
});
const page = (title, html, headers = {}) => ({
  status: 200,
  headers: { "content-type": "text/html; charset=utf-8", ...headers },
  body: `<!doctype html><title>${title}</title><meta name="viewport" content="width=device-width">${html}`,
});
const badCredentials = () => json(401, { message: "Bad credentials", status: "401" });

export const DEFAULT_REPOSITORY = "e2e-public/storefront";
export const DEFAULT_PULL = `${DEFAULT_REPOSITORY}#418`;

export function createSignIn({ clientId, clientSecret, slug }) {
  const codes = new Map();
  const state = {
    /** `{ login, accessToken, refreshToken, revoked, expiresAt }`. */
    tokens: [],
    /** Reviews that arrived: `{ id, repository, number, login, userId, commitId, body, comments, url }`. */
    reviews: [],
    /** Tries to post, also those that were refused: `{ repository, number, login, status }`. */
    posts: [],
  };
  const switches = new Map();
  /** Seconds a user token lasts. Below five minutes, the app refreshes it before every use. */
  let tokenSeconds = EIGHT_HOURS;

  const liveTokens = () => state.tokens.filter((token) => !token.revoked && token.expiresAt > Date.now());

  /** The login a request is made for; `null` without a token, `undefined` for one that does not work. */
  function loginOf(authorization) {
    if (authorization === undefined) return null;
    const value = authorization.replace(/^(?:token|bearer) /i, "");
    return liveTokens().find((token) => token.accessToken === value)?.login;
  }

  function tokenAnswer(login) {
    const token = {
      login,
      accessToken: random("ghu_"),
      refreshToken: random("ghr_"),
      revoked: false,
      expiresAt: Date.now() + tokenSeconds * 1000,
    };
    state.tokens.push(token);
    return json(200, {
      access_token: token.accessToken,
      token_type: "bearer",
      scope: "",
      expires_in: tokenSeconds,
      refresh_token: token.refreshToken,
      refresh_token_expires_in: SIX_MONTHS,
    });
  }

  function exchange({ body }) {
    if (switches.has("down")) return json(503, { message: "Service unavailable" });
    const form = new URLSearchParams(body);
    if (form.get("client_id") !== clientId || form.get("client_secret") !== clientSecret) {
      return json(200, { error: "incorrect_client_credentials" });
    }
    if (form.get("grant_type") === "refresh_token") {
      const old = state.tokens.find((token) => token.refreshToken === form.get("refresh_token"));
      if (old === undefined || old.revoked || switches.has("token-refused")) return json(200, { error: "bad_refresh_token" });
      old.revoked = true;
      return tokenAnswer(old.login);
    }
    const code = codes.get(form.get("code"));
    codes.delete(form.get("code"));
    const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
    if (code === undefined || code.challenge !== challenge) return json(200, { error: "bad_verification_code" });
    if (code.redirectUri !== form.get("redirect_uri")) return json(200, { error: "redirect_uri_mismatch" });
    return tokenAnswer(code.login);
  }

  function revoke({ params, headers, body }) {
    const basic = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;
    if (params.client !== clientId || headers.authorization !== basic) return badCredentials();
    if (switches.has("revoke-fails")) return json(500, { message: "Server Error" });
    const token = liveTokens().find((live) => live.accessToken === JSON.parse(body).access_token);
    if (token === undefined) return json(404, { message: "Not Found" });
    for (const other of state.tokens) {
      if (other === token || (params.what === "grant" && other.login === token.login)) other.revoked = true;
    }
    return json(204);
  }

  /** The page that asks. Whoever agreed before and still has a grant is sent on at once, as GitHub does. */
  function authorize({ query, headers }) {
    if (query.get("client_id") !== clientId || query.get("code_challenge_method") !== "S256") {
      return { ...page("Fake GitHub", "<h1>This app does not exist</h1>"), status: 404 };
    }
    const known = /(?:^|; )fake_github_user=([\w-]+)/.exec(headers.cookie ?? "")?.[1];
    if (known !== undefined && liveTokens().some(({ login }) => login === known)) return allow({ query, login: known });
    const link = (extra) => `/login/oauth/fake-answer?${new URLSearchParams([...query, ...Object.entries(extra)])}`;
    const people = Object.keys(USERS).map((login) => `<p><a href="${escapeHtml(link({ as: login }))}">Authorize as ${login}</a></p>`);
    return page("Fake GitHub", `<h1>Fake GitHub</h1><p>The app asks for access.</p>${people.join("")}<p><a href="${escapeHtml(link({ cancel: "1" }))}">Cancel</a></p>`);
  }

  function allow({ query, login }) {
    const code = random("", 10);
    codes.set(code, { login, challenge: query.get("code_challenge"), redirectUri: query.get("redirect_uri") });
    const to = `${query.get("redirect_uri")}?${new URLSearchParams({ code, state: query.get("state") ?? "" })}`;
    return { status: 302, headers: { location: to, "set-cookie": `fake_github_user=${login}; Path=/; Secure; HttpOnly` }, body: "" };
  }

  function answerOfPerson({ query }) {
    if (USERS[query.get("as")] !== undefined) return allow({ query, login: query.get("as") });
    const refusal = new URLSearchParams({ error: "access_denied", error_description: "The user has denied access.", state: query.get("state") ?? "" });
    return { status: 302, headers: { location: `${query.get("redirect_uri")}?${refusal}` }, body: "" };
  }

  /** An endpoint for signed-in people. */
  const forUser = (path, answer, method = "GET") => ({
    host: API,
    method,
    path,
    handle: (request) => (request.login ? answer(request) : json(401, { message: "Requires authentication", status: "401" })),
  });

  const installationsOf = (login) => {
    if (switches.has("no-installation")) return [];
    const all = INSTALLATIONS[login] ?? [];
    return switches.has("only-private") ? all.filter(({ account }) => account === "e2e-private") : all;
  };
  const paged = (items, query, name) => {
    const size = Math.min(Number(query.get("per_page") ?? 30), 100);
    const from = (Number(query.get("page") ?? 1) - 1) * size;
    return json(200, { total_count: items.length, [name]: items.slice(from, from + size) });
  };

  const routes = [
    { host: PAGES, method: "GET", path: "/login/oauth/authorize", handle: authorize },
    { host: PAGES, method: "GET", path: "/login/oauth/fake-answer", handle: answerOfPerson },
    { host: PAGES, method: "POST", path: "/login/oauth/access_token", handle: exchange },
    { host: API, method: "DELETE", path: "/applications/:client/:what", handle: revoke },
    forUser("/user", ({ login }) => json(200, { ...USERS[login], type: "User", email: "private@example.com", name: "Not to be kept" })),
    forUser("/user/installations", ({ login, query }) =>
      paged(
        installationsOf(login).map(({ id, account, type, selection, suspended }) => ({
          id,
          account: { login: account, type },
          app_slug: slug,
          repository_selection: selection,
          suspended_at: suspended ? "2026-11-02T10:00:00Z" : null,
          html_url: type === "User" ? `https://github.com/settings/installations/${id}` : `https://github.com/organizations/${account}/settings/installations/${id}`,
        })),
        query,
        "installations",
      ),
    ),
    forUser("/user/installations/:id/repositories", ({ login, params, query, findRepository, describeRepository }) => {
      const installation = installationsOf(login).find(({ id }) => String(id) === params.id);
      if (installation === undefined) return json(404, { message: "Not Found" });
      if (installation.suspended) return json(403, { message: "This installation has been suspended" });
      const repositories = installation.repositories.flatMap((name) => {
        const repository = findRepository(...name.split("/"));
        return repository === null ? [] : [describeRepository(repository)];
      });
      return paged(repositories, query, "repositories");
    }),
    forUser(
      "/repos/:owner/:repo/pulls/:number/reviews",
      async ({ login, body, repository, pull }) => {
        const name = `${repository.owner}/${repository.name}`;
        const attempt = { repository: name, number: pull.number, login, status: 0 };
        state.posts.push(attempt);
        const { event, commit_id: commitId, body: text, comments = [] } = JSON.parse(body);

        const store = () => {
          const id = 9_000_000 + state.reviews.length;
          const url = `https://github.com/${name}/pull/${pull.number}#pullrequestreview-${id}`;
          state.reviews.push({ id, repository: name, number: pull.number, login, userId: USERS[login].id, commitId, body: text, comments, url });
          return json(200, reviewBody(state.reviews.at(-1)));
        };
        const answers = {
          307: () => ({ status: 307, headers: { location: "https://api.github.com/repositories/1/pulls/1/reviews" }, body: "" }),
          401: badCredentials,
          403: () => json(403, { message: "Resource not accessible by integration", status: "403" }),
          404: () => json(404, { message: "Not Found", status: "404" }),
          422: () => json(422, { message: "Unprocessable Entity", errors: ["Pull request review thread line must be part of the diff"], status: "422" }),
          429: () => json(429, { message: "You have exceeded a secondary rate limit.", status: "429" }, { "retry-after": "60" }),
          500: () => json(500, { message: "Server Error" }),
          drop: () => ({ drop: true }),
          slow: async () => (await sleep(4_000), store()),
          "500-stored": () => (store(), json(500, { message: "Server Error" })),
          "drop-stored": () => (store(), { drop: true }),
        };
        const chosen = answers[switches.get("post")];
        const badLine = comments.find((comment) => !canBeCommented(pull, comment));
        const result = await (chosen ?? (event !== "COMMENT" || commitId !== pull.headSha || badLine !== undefined ? answers[422] : store))();
        attempt.status = result.status ?? 0;
        return result;
      },
      "POST",
    ),
  ];

  return {
    state,
    switches,
    routes,
    liveTokens,
    loginOf,
    reviewBody,
    setTokenSeconds: (seconds) => (tokenSeconds = seconds),
    /** What a bad day does to any request that carries a user token. Null: nothing. */
    async trouble({ host, login, path }) {
      if (switches.has("slow")) await sleep(Number(switches.get("slow")) || 2_000);
      if (host !== API || path.startsWith("/applications/")) return null;
      if (login === undefined) return badCredentials();
      if (login === null) return null;
      if (switches.has("token-refused")) return badCredentials();
      if (switches.has("down")) return json(503, { message: "Service unavailable" });
      if (switches.has("rate-limit")) {
        return json(403, { message: "API rate limit exceeded", status: "403" }, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.ceil(Date.now() / 1000) + 600) });
      }
      return null;
    },
    /** All as at the start. Tokens stay, so nobody is signed out. */
    reset() {
      switches.clear();
      tokenSeconds = EIGHT_HOURS;
      state.reviews.length = 0;
      state.posts.length = 0;
    },
  };
}

function reviewBody({ id, userId, login, body, commitId, url }) {
  return { id, user: { id: userId, login, type: "User" }, body, state: "COMMENTED", commit_id: commitId, html_url: url, submitted_at: new Date().toISOString() };
}

/** Whether both ends of a comment are lines that the patch shows on its new side, in one hunk. */
function canBeCommented(pull, { path, line, side, start_line: start = null }) {
  const patch = pull.files.find((file) => file.filename === path)?.patch;
  if (patch === undefined || side !== "RIGHT") return false;
  let number = 0;
  let hunk = [];
  const hunks = [];
  for (const text of patch.split("\n")) {
    const header = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(text);
    if (header !== null) {
      number = Number(header[1]);
      hunk = [];
      hunks.push(hunk);
    } else if (!text.startsWith("-") && !text.startsWith("\\")) {
      hunk.push(number);
      number += 1;
    }
  }
  return hunks.some((shown) => shown.includes(line) && (start === null || (start < line && shown.includes(start))));
}
