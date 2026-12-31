/**
 * `npm run e2e:serve`: builds a copy of the app, starts it against the fakes and leaves it running, for a look by hand or
 * for a script of your own (`lib/attach.mjs`). It has accounts unless `--state off` is given.
 *
 * In a normal browser, github.com is the real one. So sign in with the link that is printed, not with the button of the
 * app, and do not follow the links to GitHub.
 */
import { USERS } from "./accounts.mjs";
import { EXPECTED } from "./fixtures.mjs";
import { SetupError } from "./lib/env.mjs";
import { HISTORY_STATES } from "./lib/seeds.mjs";
import { main, parseOptions, startStack, usage } from "./lib/stack.mjs";

const HELP = usage(
  "e2e:serve",
  "Starts the app with the Mock provider against a fake GitHub and a fake Upstash, and keeps it running until Ctrl+C.",
  `  --state <name>   the reviews of octocat: ${HISTORY_STATES.join(", ")} (default typical),
                   or off: no accounts at all
`,
);

await main(async (argv) => {
  const options = parseOptions(argv, { values: ["state"] });
  if (options.help) {
    console.log(HELP);
    return true;
  }
  const { state = "typical" } = options;
  if (state !== "off" && !HISTORY_STATES.includes(state)) throw new SetupError(`--state is off, ${HISTORY_STATES.join(", ")}`);

  const { app, accounts, fake } = await startStack(options, { plain: state === "off", accounts: state !== "off" });
  console.log(`\nApp:     ${(app ?? accounts.app).base}`);
  if (accounts !== null) {
    await accounts.histories.set("octocat", state);
    await accounts.histories.set("mira-k", "other");
    for (const login of Object.keys(USERS)) console.log(`Sign in: ${fake.apiUrl}/__sign-in?as=${login}&to=/reviews`);
    console.log(`Change:  ${fake.apiUrl}/__history?of=octocat&state=full, /__set?post=422, /__reset (all in lib/controls.mjs)`);
  }
  console.log(`State:   ${fake.apiUrl}/__state\n\nTry these on the start page:`);
  const { storefront, withoutPatch, repository, platform, refused } = EXPECTED;
  for (const [what, url] of [
    ["every kind of file", storefront.url],
    ["no patch at all", withoutPatch.url],
    ["a whole repository", repository.url],
    ["340 files", platform.url],
    ["private", refused.private],
  ]) {
    console.log(`  ${url}  (${what})`);
  }
  await new Promise(() => {}); // until a signal ends the process
});
