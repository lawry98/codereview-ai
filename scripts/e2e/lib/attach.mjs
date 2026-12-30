/**
 * For scripts of your own against a running `npm run e2e:serve -- --work <dir>`:
 *
 *     import { attach } from ".../scripts/e2e/lib/attach.mjs";
 *     const app = await attach("<dir>");
 *     await app.history("typical");                       // of octocat; or app.history("other", "mira-k")
 *     await app.set({ post: "422" });                     // and app.unset("post"), app.reset()
 *     const { page, context } = await app.visitor({ viewport: { width: 375, height: 812 }, theme: "dark", as: "octocat" });
 *     await page.goto("/reviews");
 *     await app.close();
 *
 * The browser opens the fake github.com, so signing in by hand works in it as well.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";

import { createVisitors, launchBrowser, loadPlaywright } from "./browser.mjs";
import { signIn } from "./people.mjs";

export async function attach(work) {
  const running = JSON.parse(await readFile(path.join(work, "running.json"), "utf8"));
  const base = running.accounts ?? running.app;
  const ask = async (name, query = {}) => {
    const response = await fetch(`${running.apiUrl}/__${name}?${new URLSearchParams(query)}`);
    if (!response.ok) throw new Error(`${name} answered ${response.status}: ${await response.text()}`);
    return response;
  };
  const browser = await launchBrowser(loadPlaywright(), running);
  const visitors = createVisitors(browser, base);
  return {
    base,
    browser,
    visitors,
    set: (switches) => ask("set", switches),
    unset: (...names) => ask("unset", Object.fromEntries(names.map((name) => [name, ""]))),
    reset: () => ask("reset"),
    history: (state, of = "octocat") => ask("history", { state, of }),
    state: async () => (await ask("state")).json(),
    /** A browser of its own. `as`: signed in from the start. */
    async visitor({ as, ...options } = {}) {
      const visitor = await visitors.newVisitor(options);
      if (as !== undefined) await signIn(visitor.context, base, running, as);
      return visitor;
    },
    close: () => browser.close(),
  };
}
