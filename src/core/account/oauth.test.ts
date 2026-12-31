import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AccountsCredentials } from "../config";
import {
  authorizeUrl,
  exchangeCode,
  fetchGitHubAccount,
  refreshTokens,
  revokeGrant,
  revokeToken,
} from "./oauth";

const NOW = new Date("2026-12-29T12:00:00.000Z");
// Assembled at runtime, so the repo never contains a credential-shaped text.
const credentials: AccountsCredentials = {
  clientId: "Iv23.testclient",
  clientSecret: "c1".repeat(20),
  sessionSecret: "s1".repeat(20),
};
const ACCESS = "ghu_" + "a1".repeat(18);
const REFRESH = "ghr_" + "b2".repeat(38);
const GRANT = { code: "code-1", verifier: "v".repeat(43), redirectUri: "https://reviews.example.com/cb" };
const ANSWER = {
  access_token: ACCESS,
  expires_in: 28_800,
  refresh_token: REFRESH,
  refresh_token_expires_in: 15_897_600,
  token_type: "bearer",
  scope: "",
};

const fetchMock = vi.fn<typeof fetch>();
const logs: string[] = [];

beforeEach(() => {
  logs.length = 0;
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  for (const level of ["debug", "log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => void logs.push(args.map(String).join(" ")));
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  expect(logs).toEqual([]);
});

const answer = (body: unknown, status = 200) => fetchMock.mockResolvedValueOnce(Response.json(body, { status }));
const lastCall = () => {
  const [url, init] = fetchMock.mock.lastCall ?? [];
  return { url: String(url), init: init ?? {}, headers: new Headers(init?.headers) };
};

describe("authorizeUrl", () => {
  it("sends the browser to GitHub with state and challenge, and without a secret or a scope", () => {
    const url = new URL(
      authorizeUrl({
        clientId: credentials.clientId,
        redirectUri: "https://reviews.example.com/api/auth/github/callback",
        state: "a&b=c",
        challenge: "ch",
      }),
    );
    expect(url.origin + url.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: credentials.clientId,
      redirect_uri: "https://reviews.example.com/api/auth/github/callback",
      state: "a&b=c",
      code_challenge: "ch",
      code_challenge_method: "S256",
    });
  });
});

describe("exchangeCode and refreshTokens", () => {
  it("send what GitHub needs in the body, to this one address", async () => {
    answer(ANSWER);
    expect(await exchangeCode(credentials, GRANT, NOW)).toEqual({
      ok: true,
      value: {
        accessToken: ACCESS,
        accessExpiresAt: "2026-12-29T20:00:00.000Z",
        refreshToken: REFRESH,
        refreshExpiresAt: "2027-07-01T12:00:00.000Z",
      },
    });
    const { url, init, headers } = lastCall();
    expect(url).toBe("https://github.com/login/oauth/access_token");
    expect(init).toMatchObject({ method: "POST", redirect: "error", cache: "no-store" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(headers.get("accept")).toBe("application/json");
    expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      code: "code-1",
      code_verifier: GRANT.verifier,
      redirect_uri: GRANT.redirectUri,
    });

    answer(ANSWER);
    expect((await refreshTokens(credentials, REFRESH, NOW)).ok).toBe(true);
    expect(Object.fromEntries(lastCall().init.body as URLSearchParams)).toEqual({
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      grant_type: "refresh_token",
      refresh_token: REFRESH,
    });
  });

  it("know tokens that never end", async () => {
    answer({ access_token: ACCESS, token_type: "bearer" });
    expect(await exchangeCode(credentials, GRANT, NOW)).toEqual({
      ok: true,
      value: { accessToken: ACCESS, accessExpiresAt: null, refreshToken: null, refreshExpiresAt: null },
    });
  });

  it.each([
    ["bad_verification_code", "rejected"],
    ["bad_refresh_token", "rejected"],
    ["incorrect_client_credentials", "misconfigured"],
    ["redirect_uri_mismatch", "misconfigured"],
    ["something_new", "unavailable"],
  ])("read the error %s in a 200 as %s", async (error, code) => {
    answer({ error, error_description: `About ${REFRESH}`, access_token: ACCESS });
    expect(await exchangeCode(credentials, GRANT, NOW)).toEqual({ ok: false, code });
  });

  it.each([
    ["a server error", { ...ANSWER }, 500],
    ["no token", { token_type: "bearer" }, 200],
    ["a token that does not fit into a header", { ...ANSWER, access_token: "a\r\nb" }, 200],
    ["a strange lifetime", { ...ANSWER, expires_in: -1 }, 200],
    ["no object", ["x"], 200],
  ])("do not use %s", async (_name, body, status) => {
    answer(body, status);
    expect(await exchangeCode(credentials, GRANT, NOW)).toEqual({ ok: false, code: "unavailable" });
  });

  it("do not throw when GitHub cannot be reached or answers with a page", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError(`fetch failed for ${REFRESH}`));
    expect(await refreshTokens(credentials, REFRESH, NOW)).toEqual({ ok: false, code: "unavailable" });
    fetchMock.mockResolvedValueOnce(new Response("<html>", { status: 200 }));
    expect(await refreshTokens(credentials, REFRESH, NOW)).toEqual({ ok: false, code: "unavailable" });
  });
});

describe("fetchGitHubAccount", () => {
  it("keeps the id and the login, nothing else", async () => {
    answer({ id: 583231, login: "octocat", email: "private@example.com", name: "The Octocat" });
    expect(await fetchGitHubAccount(ACCESS)).toEqual({ ok: true, value: { accountId: "583231", login: "octocat" } });
    const { url, init, headers } = lastCall();
    expect(url).toBe("https://api.github.com/user");
    expect(headers.get("authorization")).toBe(`token ${ACCESS}`);
    expect(init.cache).toBe("no-store");
  });

  it.each([
    ["an id that is no number", { id: "583231", login: "octocat" }],
    ["the id 0", { id: 0, login: "octocat" }],
    ["a negative id", { id: -5, login: "octocat" }],
    ["a login with a path in it", { id: 1, login: "../x" }],
    ["no login", { id: 1 }],
    ["nothing", null],
  ])("does not use %s", async (_name, body) => {
    answer(body);
    expect(await fetchGitHubAccount(ACCESS)).toEqual({ ok: false, code: "unavailable" });
  });

  it("does not throw for a refused token or a lost connection", async () => {
    answer({ message: "Bad credentials" }, 401);
    expect(await fetchGitHubAccount(ACCESS)).toEqual({ ok: false, code: "unavailable" });
    fetchMock.mockRejectedValueOnce(new Error(ACCESS));
    expect(await fetchGitHubAccount(ACCESS)).toEqual({ ok: false, code: "unavailable" });
  });
});

describe("revokeToken and revokeGrant", () => {
  it("say true only when GitHub confirmed", async () => {
    for (const [revoke, what] of [
      [revokeToken, "token"],
      [revokeGrant, "grant"],
    ] as const) {
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
      expect(await revoke(credentials, ACCESS)).toBe(true);
      const { url, init, headers } = lastCall();
      expect(url).toBe(`https://api.github.com/applications/${credentials.clientId}/${what}`);
      expect(init).toMatchObject({ method: "DELETE", redirect: "error", body: JSON.stringify({ access_token: ACCESS }) });
      const basic = Buffer.from(headers.get("authorization")?.replace("Basic ", "") ?? "", "base64").toString();
      expect(basic).toBe(`${credentials.clientId}:${credentials.clientSecret}`);

      for (const status of [200, 302, 401, 404, 422, 500]) {
        fetchMock.mockResolvedValueOnce(new Response("{}", { status }));
        expect(await revoke(credentials, ACCESS), String(status)).toBe(false);
      }
      fetchMock.mockRejectedValueOnce(new Error("lost"));
      expect(await revoke(credentials, ACCESS)).toBe(false);
    }
  });
});
