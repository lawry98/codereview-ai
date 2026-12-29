/**
 * `npm run e2e`: the app in a real browser, against a fake GitHub. It builds a copy of the app, starts it with
 * `next start`, runs every scenario, prints one line for each and ends with 0 when all of them passed.
 *
 * Nothing here can reach the real GitHub or an AI provider: the server's environment holds no credential
 * (`lib/env.mjs`), its process cannot open a connection to another machine (`preload.mjs`), and in the browser no name
 * resolves but github.com, to the fake (`lib/browser.mjs`). Each of the three is checked before the first scenario.
 *
 * It is not part of the build, the tests or CI, which have no browser.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { createVisitors, launchBrowser, loadPlaywright } from "./lib/browser.mjs";
import { SetupError } from "./lib/env.mjs";
import { createReport } from "./lib/report.mjs";
import { main, parseOptions, startStack, usage } from "./lib/stack.mjs";
import { ADDRESS } from "./scenarios/address.mjs";
import { LOOKS } from "./scenarios/looks.mjs";
import { REFUSALS } from "./scenarios/refusals.mjs";
import { REVIEWS } from "./scenarios/reviews.mjs";
import { SERVER } from "./scenarios/server.mjs";
import { START } from "./scenarios/start.mjs";

/** `SERVER` is last: it looks back at everything the others did. */
const SCENARIOS = [...START, ...REVIEWS, ...ADDRESS, ...REFUSALS, ...LOOKS, ...SERVER];

const HELP = usage(
  "e2e",
  "Runs the scenarios in scripts/e2e/scenarios in Chromium, against a fake GitHub and the Mock provider.",
  `  --only <text>    only the scenarios with this text in their name
  --list           print the names of the scenarios
  --shots <dir>    where the screenshots go (default: shots in the --work directory)
  --json <file>    write the whole report there as well
  --verbose        print the checks that passed, too
  --headed         show the browser
`,
);

await main(async (argv) => {
  const options = parseOptions(argv, { flags: ["list", "verbose", "headed"], values: ["only", "shots", "json"] });
  if (options.help) {
    console.log(HELP);
    return true;
  }
  if (options.list) {
    for (const { name } of SCENARIOS) console.log(name);
    return true;
  }
  const wanted = SCENARIOS.filter(({ name }) => name.toLowerCase().includes((options.only ?? "").toLowerCase()));
  if (wanted.length === 0) throw new SetupError(`no scenario has "${options.only}" in its name (see --list)`);

  const chromium = loadPlaywright();
  const stack = await startStack(options);
  const { app, fake, space } = stack;
  const shots = path.resolve(options.shots ?? path.join(space.dir, "shots"));
  await mkdir(shots, { recursive: true });

  let browser = null;
  try {
    browser = await launchBrowser(chromium, { pagesPort: fake.pagesPort, headed: options.headed });
    const visitors = createVisitors(browser, app.base);
    const report = createReport({ verbose: options.verbose });
    for (const { name, run } of wanted) {
      await report.run(name, (check) => run({ check, app, fake, shots, visitors, newVisitor: visitors.newVisitor }));
      await visitors.closeAll();
    }
    const passed = report.finish();
    console.log(`Screenshots: ${shots}`);
    if (options.json !== undefined) await report.save(path.resolve(options.json));
    return passed;
  } finally {
    await writeFile(space.log("server"), app.output.join(""));
    await browser?.close();
    await stack.stop();
  }
});
