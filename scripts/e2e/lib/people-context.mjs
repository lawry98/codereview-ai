/** What the scenarios about accounts work with: the server that has them, the two fakes behind it, and its visitors. */
import { createVisitors } from "./browser.mjs";
import { signIn, signInOverHttp } from "./people.mjs";

export function createPeople(browser, { fake, accounts }) {
  const { app, upstash, histories, secrets } = accounts;
  const visitors = createVisitors(browser, app.base);
  const github = fake.signIn;
  /** The `Cookie` header of a new session. */
  const cookieOf = async (login) => (await signInOverHttp(app.base, fake, login)).map((line) => line.split(";", 1)[0]).join("; ");

  return {
    base: app.base,
    app,
    upstash,
    histories,
    visitors,
    /** Tokens, posted reviews and tries to post. */
    github: github.state,
    liveTokens: (login) => github.liveTokens().filter((token) => token.login === login),
    setTokenSeconds: github.setTokenSeconds,
    /** The secrets of the app, and every token there is: none of them may turn up anywhere. */
    secrets: () => [...secrets, ...github.state.tokens.flatMap(({ accessToken, refreshToken }) => [accessToken, refreshToken])],

    /** A store with nothing in it but these reviews, a GitHub on a good day, and nobody signed in. */
    async fresh(state = "typical") {
      github.reset();
      for (const token of github.state.tokens) token.revoked = true;
      await upstash.forget();
      await histories.set("octocat", state);
      await histories.set("mira-k", "other");
    },
    set: (name, value = "") => github.switches.set(name, value),
    unset: (name) => github.switches.delete(name),

    /** A browser of its own. `as`: signed in from the start. */
    async visitor({ as, ...options } = {}) {
      const visitor = await visitors.newVisitor(options);
      if (as !== undefined) await signIn(visitor.context, app.base, fake, as);
      return visitor;
    },

    cookieOf,
    /** Requests of somebody who is signed in, without a browser: `send("GET", "/api/account/history")`. */
    async client(login) {
      const cookie = login === null ? "" : await cookieOf(login);
      return async (method, path, { json, origin = app.base } = {}) => {
        const response = await fetch(app.base + path, {
          method,
          redirect: "manual",
          headers: {
            ...(cookie === "" ? null : { cookie }),
            ...(method === "GET" || origin === null ? null : { origin }),
            ...(json === undefined ? null : { "content-type": "application/json" }),
          },
          body: json === undefined ? undefined : JSON.stringify(json),
        });
        const text = await response.text();
        return { status: response.status, headers: response.headers, text, body: /json/.test(response.headers.get("content-type") ?? "") ? JSON.parse(text) : null };
      };
    },
  };
}

/** The reviews of somebody, newest first, as the app lists them. */
export async function reviewsOf(send) {
  return (await send("GET", "/api/account/history")).body.items;
}
