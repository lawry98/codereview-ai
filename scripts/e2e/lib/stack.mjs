/** Everything a run needs, started in order and stopped again however it ends: the build, the fakes, the app. */
import { writeFile } from "node:fs/promises";
import path from "node:path";

import { madeUpApp } from "../accounts.mjs";
import { startFakeGitHub } from "../fake-github.mjs";
import { createSignIn } from "../fake-sign-in.mjs";
import { startFakeUpstash } from "../fake-upstash.mjs";
import { buildApp, killEverything, makeCertificate, ROOT, startApp, workspace } from "./app.mjs";
import { addControls } from "./controls.mjs";
import { madeUpSecret, refuseRealCredentials, SetupError, StepError } from "./env.mjs";
import { createHistories, makeSeeds } from "./seeds.mjs";

const DEFAULT_PORT = 4323;

const COMMON_OPTIONS = `  --skip-build     start the last build again
  --port <n>       port of the app (default ${DEFAULT_PORT})
  --source <dir>   build another checkout (default: this one)
  --work <dir>     where the copy of the app and the logs go (default: a directory in the system's temporary one)
  --help           print this help`;

export const PREREQUISITES = `Needs, besides npm ci: OpenSSL, and Playwright with its full Chromium. Playwright is not a dependency of this project:
install it globally and set NODE_PATH to the output of \`npm root -g\`. The build downloads two fonts from Google.

Refuses to start while the environment holds a credential of the app (GITHUB_TOKEN, ANTHROPIC_API_KEY, ...).`;

export const usage = (command, about, options = "") =>
  `Usage: npm run ${command} -- [options]\n\n${about}\n\nOptions:\n${options}${COMMON_OPTIONS}\n\n${PREREQUISITES}`;

/** Reads `--name value` and `--name`. `flags` and `values` are the options of one command besides the common ones. */
export function parseOptions(argv, { flags = [], values = [] } = {}) {
  const known = { flags: ["skip-build", "help", ...flags], values: ["port", "source", "work", ...values] };
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const [name, inline] = argv[index].replace(/^--/, "").split(/=(.*)/s);
    if (!argv[index].startsWith("--")) throw new SetupError(`unexpected argument ${argv[index]} (see --help)`);
    if (known.flags.includes(name) && inline === undefined) {
      options[name] = true;
    } else if (known.values.includes(name)) {
      const value = inline ?? argv[(index += 1)];
      if (value === undefined || value === "") throw new SetupError(`--${name} needs a value`);
      options[name] = value;
    } else {
      throw new SetupError(`unknown option --${name} (see --help)`);
    }
  }
  const port = Number(options.port ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new SetupError("--port needs a number from 1 to 65535");
  return { ...options, port };
}

/** What the app may do in a run: enough free reviews for all scenarios. */
const SETTINGS = { RATE_LIMIT_PER_DAY: "10000", DEMO_DAILY_LIMIT: "100000" };

/**
 * Starts what is asked for: `plain`, the app as it is without sign-in, on `options.port`, and `accounts`, the same build
 * with sign-in and the fake Upstash, on that port or the next one. `app` is the plain one, `accounts` has
 * `{ app, upstash, histories }`; what was not asked for is null.
 */
export async function startStack(options, { plain = true, accounts = true } = {}) {
  refuseRealCredentials();
  const space = workspace(options.source ?? ROOT, options.work);
  if (!options["skip-build"]) {
    console.log(`Building a copy of the app in ${space.app}`);
    await buildApp(space);
  }

  const running = [];
  const stop = async () => {
    for (const part of running.splice(0).reverse()) await part();
  };
  try {
    const client = { ...madeUpApp(), clientSecret: madeUpSecret() };
    const signIn = createSignIn(client);
    const fake = await startFakeGitHub({ tls: await makeCertificate(space), signIn });
    running.push(fake.close);

    let app = null;
    if (plain) {
      app = await startApp(space, { port: options.port, fake, settings: SETTINGS, madeUp: [] });
      running.push(app.stop);
    }
    const signedIn = accounts ? await startWithAccounts() : null;
    addControls(fake, signedIn);
    const { apiUrl, pagesPort } = fake;
    const bases = { app: app?.base ?? null, accounts: signedIn?.app.base ?? null };
    await writeFile(path.join(space.dir, "running.json"), JSON.stringify({ ...bases, apiUrl, pagesPort }));
    return { space, fake, app, accounts: signedIn, stop };

    async function startWithAccounts() {
      const upstash = await startFakeUpstash();
      running.push(upstash.close);
      const histories = createHistories(upstash, await makeSeeds(space, fake, { reuse: options["skip-build"] }));
      const port = plain ? options.port + 1 : options.port;
      const secrets = {
        GITHUB_APP_CLIENT_ID: client.clientId,
        GITHUB_APP_CLIENT_SECRET: client.clientSecret,
        SESSION_SECRET: madeUpSecret(),
        UPSTASH_REDIS_REST_URL: upstash.url,
        UPSTASH_REDIS_REST_TOKEN: upstash.token,
      };
      const settings = { ...SETTINGS, ...secrets, GITHUB_APP_SLUG: client.slug, PUBLIC_BASE_URL: `http://127.0.0.1:${port}` };
      const server = await startApp(space, { port, fake, settings, madeUp: Object.keys(secrets) });
      running.push(server.stop);
      return { app: server, upstash, histories, secrets: [client.clientSecret, secrets.SESSION_SECRET] };
    }
  } catch (error) {
    await stop();
    throw error;
  }
}

/** Runs a command to its exit code: 0 passed, 1 failed, 2 could not start. Nothing that it started stays behind. */
export async function main(command) {
  process.on("exit", killEverything);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(130));
  try {
    process.exit((await command(process.argv.slice(2))) ? 0 : 1);
  } catch (error) {
    if (error instanceof SetupError) {
      console.error(`Cannot start: ${error.message}`);
      process.exit(2);
    }
    console.error(error instanceof StepError ? `Failed: ${error.message}` : error);
    process.exit(1);
  }
}
