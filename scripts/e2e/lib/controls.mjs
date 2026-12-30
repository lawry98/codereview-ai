/**
 * Addresses of the fake GitHub that change what happens while everything runs. For scripts and for a browser alike, so
 * all of them are plain links.
 *
 * | Address | |
 * | --- | --- |
 * | `/__sign-in?as=octocat&to=/reviews` | signs this browser in and opens a page of the app. Not through github.com |
 * | `/__history?of=octocat&state=typical` | another history, see `HISTORY_STATES` |
 * | `/__set?post=422&slow=2000` | switches on, see `fake-sign-in.mjs` |
 * | `/__unset?post` | switches off |
 * | `/__reset` | all switches off, no reviews posted, all limits of the app as new |
 * | `/__state` | requests, tokens, what was posted, switches |
 * | `/__store` | all that the app has stored |
 * | `/__save-fails`, `/__save-works` | whether a finished review can be saved |
 */
import { signInOverHttp } from "./people.mjs";

const text = (status, body, headers = {}) => ({ status, headers: { "content-type": "text/plain; charset=utf-8", ...headers }, body });

export function addControls(fake, accounts) {
  const { control, signIn } = fake;

  control.set("/__set", ({ query }) => {
    for (const [name, value] of query) signIn.switches.set(name, value);
    return text(200, `on: ${[...signIn.switches].map(([name, value]) => (value === "" ? name : `${name}=${value}`)).join(", ")}\n`);
  });
  control.set("/__unset", ({ query }) => {
    for (const [name] of query) signIn.switches.delete(name);
    return text(200, "done\n");
  });
  control.set("/__reset", async () => {
    signIn.reset();
    await accounts?.upstash.forget((key) => key.startsWith("rl:"));
    return text(200, "done\n");
  });
  if (accounts === null) return;

  const { app, upstash, histories } = accounts;
  let worksAgain = null;
  control.set("/__sign-in", async ({ query }) => {
    const cookies = await signInOverHttp(app.base, fake, query.get("as") ?? "octocat");
    // Cookies belong to a host, whatever its port, so this answer can set those of the app.
    return { status: 302, headers: { location: `${app.base}${query.get("to") ?? "/"}`, "set-cookie": cookies }, body: "" };
  });
  control.set("/__history", async ({ query }) => {
    await histories.set(query.get("of") ?? "octocat", query.get("state") ?? "typical");
    return text(200, "done\n");
  });
  control.set("/__store", () => ({ status: 200, headers: { "content-type": "application/json" }, body: upstash.dump() }));
  control.set("/__save-fails", () => {
    worksAgain ??= upstash.refuse(([name, key]) => name.toUpperCase() === "SET" && key.startsWith("run:"));
    return text(200, "done\n");
  });
  control.set("/__save-works", () => {
    worksAgain?.();
    worksAgain = null;
    return text(200, "done\n");
  });
}
