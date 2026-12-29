/**
 * `npm run e2e:serve`: builds a copy of the app, starts it against the fake GitHub and leaves it running, for a look by
 * hand. The addresses it prints can be pasted into the start page. A normal browser can use all of it but the links to
 * github.com, which lead to the real one there.
 */
import { EXPECTED } from "./fixtures.mjs";
import { main, parseOptions, startStack, usage } from "./lib/stack.mjs";

const HELP = usage("e2e:serve", "Starts the app with the Mock provider against a fake GitHub, and keeps it running until Ctrl+C.");

await main(async (argv) => {
  const options = parseOptions(argv);
  if (options.help) {
    console.log(HELP);
    return true;
  }
  const { app, fake } = await startStack(options);
  console.log(`\nApp:   ${app.base}\nState: ${fake.apiUrl}/__state\n\nTry these on the start page:`);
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
