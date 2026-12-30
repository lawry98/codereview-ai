/**
 * The part of GitHub that a signed-in person's token reaches here: installations, repositories, one pull request and its
 * reviews. For tests: `answer` gives a `Response`, or undefined for a request it does not know. Written after GitHub's API
 * description, not recorded.
 *
 * Everything is open to change while a test runs. By default the App is installed on `acme`, whose public repository
 * `projects-api` has the pull request 42.
 */
export interface RepositoryJson {
  name: string;
  full_name: string;
  owner: { login: string };
  private: unknown;
  visibility?: unknown;
  archived?: boolean;
  disabled?: boolean;
  description?: string | null;
  pushed_at?: string | null;
}

export interface InstallationJson {
  id: number;
  account: { login: string } | null;
  repository_selection: string;
  suspended_at: string | null;
  html_url: string;
}

export interface ReviewJson {
  id: number;
  user: { id: number; login: string } | null;
  body: string;
  html_url?: string;
}

export interface PostedJson {
  commit_id: string;
  event: string;
  body: string;
  comments?: { path: string; line: number; side: string; start_line?: number; start_side?: string; body: string }[];
}

export interface FakeUserApi {
  answer: (request: Request) => Promise<Response | undefined>;
  installations: InstallationJson[];
  /** By installation id. */
  repositories: Record<number, RepositoryJson[]>;
  pull: {
    head: { sha: string };
    base: { repo: Pick<RepositoryJson, "full_name" | "private" | "visibility"> };
    files: unknown[];
  };
  reviews: ReviewJson[];
  /** The bodies of the reviews that were sent, as they came. */
  posts: string[];
  /** How `POST .../reviews` ends. `create` stores the review and gives the usual answer. Null: it just does that. */
  onPost: ((create: () => Response, request: Request) => Promise<Response> | Response) | null;
}

export function repositoryJson(fullName: string, overrides: Partial<RepositoryJson> = {}): RepositoryJson {
  const [login, name] = fullName.split("/");
  return {
    name,
    full_name: fullName,
    owner: { login },
    private: false,
    visibility: "public",
    archived: false,
    disabled: false,
    description: null,
    pushed_at: "2026-12-28T10:00:00Z",
    ...overrides,
  };
}

export function installationJson(id: number, login: string, overrides: Partial<InstallationJson> = {}): InstallationJson {
  return {
    id,
    account: { login },
    repository_selection: "all",
    suspended_at: null,
    html_url: `https://github.com/organizations/${login}/settings/installations/${id}`,
    ...overrides,
  };
}

export interface FakeUserApiOptions {
  /** Whose token it is. Null: refused with a 401. */
  userOf: (request: Request) => { id: number; login: string } | null;
  headSha: string;
  files?: { path: string; status: string; patch: string | null }[];
}

export function createFakeUserApi({ userOf, headSha, files = [] }: FakeUserApiOptions): FakeUserApi {
  const page = <T>(items: readonly T[], url: URL): T[] => {
    const size = Number(url.searchParams.get("per_page") ?? 30);
    const start = (Number(url.searchParams.get("page") ?? 1) - 1) * size;
    return items.slice(start, start + size);
  };
  const notFound = () => Response.json({ message: "Not Found" }, { status: 404 });

  const api: FakeUserApi = {
    installations: [installationJson(7, "acme")],
    repositories: { 7: [repositoryJson("acme/projects-api")] },
    pull: {
      head: { sha: headSha },
      base: { repo: { full_name: "acme/projects-api", private: false, visibility: "public" } },
      files: files.map(({ path, status, patch }) => ({ filename: path, status, ...(patch === null ? {} : { patch }) })),
    },
    reviews: [],
    posts: [],
    onPost: null,

    async answer(request) {
      const url = new URL(request.url);
      if (url.origin !== "https://api.github.com" || !/^\/(?:user\/installations|repos)\b/.test(url.pathname)) return undefined;
      const user = userOf(request);
      if (user === null) return Response.json({ message: "Bad credentials" }, { status: 401 });
      const route = `${request.method} ${url.pathname}`;

      if (route === "GET /user/installations") {
        return Response.json({ total_count: api.installations.length, installations: page(api.installations, url) });
      }
      const installation = /^GET \/user\/installations\/(\d+)\/repositories$/.exec(route);
      if (installation !== null) {
        const all = api.repositories[Number(installation[1])];
        if (all === undefined) return notFound();
        return Response.json({ total_count: all.length, repositories: page(all, url) });
      }

      const pull = /^(GET|POST) \/repos\/acme\/projects-api\/pulls\/42(\/files|\/reviews)?$/i.exec(route);
      if (pull === null) return undefined;
      const [, method, part = ""] = pull;
      if (method === "GET" && part === "") return Response.json({ number: 42, head: api.pull.head, base: api.pull.base });
      if (method === "GET" && part === "/files") return Response.json(page(api.pull.files, url));
      if (method === "GET") return Response.json(page(api.reviews, url));
      if (part !== "/reviews") return undefined;

      const text = await request.text();
      api.posts.push(text);
      const create = () => {
        const id = 1000 + api.reviews.length;
        const html_url = `https://github.com/acme/projects-api/pull/42#pullrequestreview-${id}`;
        api.reviews.push({ id, user, body: (JSON.parse(text) as PostedJson).body, html_url });
        return Response.json({ id, html_url, state: "COMMENTED" });
      };
      return api.onPost === null ? create() : api.onPost(create, request);
    },
  };
  return api;
}
