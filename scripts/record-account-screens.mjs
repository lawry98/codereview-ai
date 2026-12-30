/**
 * The two pictures of a signed-in person for the docs: the list of reviews, and the text that is about to be posted to a
 * pull request. `record-demo-gif.mjs` takes them, on the fakes of the browser harness (`scripts/e2e/`): a GitHub and a
 * store on this machine, and an account, an organization and repositories that do not exist.
 *
 * The reviews are runs of the Mock provider on small made-up changes (`record-account-history.ts`). They are marked as
 * simulated, so the pages say so themselves. Nothing is ever posted.
 */
import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { INSTALLATIONS, USERS } from "./e2e/accounts.mjs";
import { startFakeUpstash } from "./e2e/fake-upstash.mjs";
import { lines, makeRepository } from "./e2e/fixtures.mjs";
import { ROOT, startApp } from "./e2e/lib/app.mjs";
import { madeUpSecret, serverEnv, StepError } from "./e2e/lib/env.mjs";
import { signIn } from "./e2e/lib/people.mjs";

const EXAMPLES = path.join(ROOT, "demo", "examples");
const PRELOAD = fileURLToPath(new URL("./e2e/preload.mjs", import.meta.url));
const HISTORY_SCRIPT = fileURLToPath(new URL("./record-account-history.ts", import.meta.url));

const LOGIN = "example-user";
const OWNER = "example-org";

/** The whole caption of these pictures: the names in them are as made up as the reviews. */
export const ACCOUNT_CAPTION = "Simulated: made-up account and repositories, Mock provider";

// --- What the fake GitHub has -------------------------------------------------------------------------------------

/** A demo example as a pull request. */
function exampleChange(number, slug) {
  const { pr } = JSON.parse(readFileSync(path.join(EXAMPLES, slug, "example.json"), "utf8"));
  const read = (side) => {
    const root = path.join(EXAMPLES, slug, side);
    const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
    return new Map(
      files.map(({ parentPath, name }) => {
        const file = path.join(parentPath, name);
        return [path.relative(root, file).split(path.sep).join("/"), readFileSync(file, "utf8")];
      }),
    );
  };
  const base = read("base");
  const files = [...read("head")].map(([file, after]) => ({ path: file, before: base.get(file), after }));
  return { number, title: pr.title, body: pr.description, author: LOGIN, files };
}

/** A pull request that adds one file. */
const addedFile = (number, title, file, ...text) => ({
  number,
  title,
  author: LOGIN,
  files: [{ path: file, after: lines(...text) }],
});

/** The one whose finding is about to be posted. */
const POSTED_FROM = { repo: "shop-api", number: 128 };

const PULLS = {
  "shop-api": [
    exampleChange(POSTED_FROM.number, "ts-sql-injection"),
    addedFile(
      121,
      "Cache product lists for a minute",
      "src/cache.ts",
      'import { createHash } from "node:crypto";',
      "",
      "/** One key per query, so the same search is answered from memory. */",
      "export function cacheKey(query: string): string {",
      '  return createHash("md5").update(query).digest("hex");',
      "}",
    ),
    addedFile(
      117,
      "Send a mail for every new order",
      "src/orders/notify.ts",
      'import { sendMail } from "../mail";',
      "",
      "export async function notifyAll(orders: { id: number; email: string }[]): Promise<void> {",
      "  orders.forEach(async (order) => {",
      "    await sendMail(order.email, `Order ${order.id}`);",
      "  });",
      '  console.log("mails sent", orders.length);',
      "}",
    ),
    exampleChange(109, "js-jwt-decode"),
  ],
  "shop-web": [
    addedFile(
      64,
      "Show the chosen size in the cart",
      "src/cart/size-label.js",
      "export function showSize(label, item) {",
      "  label.innerHTML = `Size ${item.size}`;",
      "  if (item.stock == 0) label.hidden = true;",
      "}",
    ),
    addedFile(
      61,
      "Undo the last change in the cart",
      "src/cart/history.js",
      "const steps = [];",
      "",
      "export function remember(cart) {",
      "  steps.push(JSON.parse(JSON.stringify(cart)));",
      "}",
      "",
      "export const undo = () => steps.pop();",
    ),
    addedFile(
      58,
      "Sort addresses by name",
      "src/account/addresses.js",
      "export function sorted(addresses) {",
      "  return [...addresses].sort((a, b) => a.name.localeCompare(b.name));",
      "}",
    ),
  ],
  reports: [exampleChange(19, "go-path-traversal"), exampleChange(17, "java-n-plus-one")],
};

/** For `startFakeGitHub`: these repositories and no others. */
export const DEMO_REPOSITORIES = Object.entries(PULLS).map(([name, pulls]) =>
  makeRepository({ owner: OWNER, name, description: null, pushedAt: new Date().toISOString(), pulls }),
);

/** The person and where the app is installed for them. The fake GitHub looks both up here. */
USERS[LOGIN] = { id: 1_000_001, login: LOGIN };
INSTALLATIONS[LOGIN] = [
  {
    id: 1,
    account: OWNER,
    type: "Organization",
    selection: "all",
    suspended: false,
    repositories: DEMO_REPOSITORIES.map(({ name }) => `${OWNER}/${name}`),
  },
];

// --- The history --------------------------------------------------------------------------------------------------

/** Newest first. `marks`: what the person noted on its findings, in their order. */
const HISTORY = [
  // Only the planted bug stays open: the Mock provider also takes two safe queries for injections.
  { ...POSTED_FROM, daysAgo: 0.02, marks: ["dismissed", null, "dismissed"] },
  { repo: "shop-web", number: 64, daysAgo: 2, marks: ["resolved"] },
  { repo: "shop-api", number: 121, daysAgo: 5, marks: ["dismissed"] },
  { repo: "reports", number: 19, daysAgo: 9, mode: "multi-agent" },
  { repo: "shop-web", number: 61, daysAgo: 12 },
  { repo: "shop-api", number: 117, daysAgo: 16, marks: ["resolved", "resolved"] },
  { repo: "shop-web", number: 58, daysAgo: 23 },
  { repo: "shop-api", number: 117, daysAgo: 26, mode: "multi-agent", marks: ["resolved"] },
  { repo: "reports", number: 17, daysAgo: 34 },
  { repo: "shop-api", number: 109, daysAgo: 40, marks: ["resolved"] },
  { repo: "shop-web", number: 64, daysAgo: 47, mode: "multi-agent" },
  { repo: "shop-api", number: 109, daysAgo: 55, mode: "multi-agent" },
  { repo: "reports", number: 19, daysAgo: 63 },
  { repo: "shop-web", number: 61, daysAgo: 71, marks: ["resolved"] },
  { repo: "shop-api", number: 121, daysAgo: 80 },
];

/** Reviews everything in `HISTORY` and saves it for the account. Returns the id of the newest review. */
async function makeHistory(space, upstash, fake) {
  const plan = {
    accountId: String(USERS[LOGIN].id),
    store: { url: upstash.url, token: upstash.token },
    reviews: HISTORY.map(({ repo, number, ...review }) => ({ url: `https://github.com/${OWNER}/${repo}/pull/${number}`, ...review })),
  };
  const env = serverEnv({ home: space.home, preload: PRELOAD, guardUrl: fake.apiUrl });
  const args = ["--import", "tsx", HISTORY_SCRIPT, JSON.stringify(plan)];
  try {
    const { stdout } = await promisify(execFile)(process.execPath, args, { cwd: ROOT, env, timeout: 120_000 });
    return stdout.trim();
  } catch (error) {
    const detail = String(error.stderr || error.message).trim().split("\n").slice(-20).join("\n");
    throw new StepError(`the reviews of ${LOGIN} could not be made:\n${detail}`);
  }
}

// --- The app and the pictures -------------------------------------------------------------------------------------

/** What `createSignIn` and the app have to agree on. The secret never existed before. */
export const madeUpClient = () => ({ clientId: "Iv23.examples", clientSecret: madeUpSecret(), slug: "example-review" });

/** Starts the build in `space` with sign-in, against `fake` and a store of its own, with the history in it. */
export async function startWithAccounts(space, { port, fake, client }) {
  const upstash = await startFakeUpstash();
  try {
    const newest = await makeHistory(space, upstash, fake);
    const secrets = {
      GITHUB_APP_CLIENT_ID: client.clientId,
      GITHUB_APP_CLIENT_SECRET: client.clientSecret,
      SESSION_SECRET: madeUpSecret(),
      UPSTASH_REDIS_REST_URL: upstash.url,
      UPSTASH_REDIS_REST_TOKEN: upstash.token,
    };
    const settings = { ...secrets, GITHUB_APP_SLUG: client.slug, PUBLIC_BASE_URL: `http://127.0.0.1:${port}` };
    const app = await startApp(space, { port, fake, settings, madeUp: Object.keys(secrets) });
    return {
      base: app.base,
      newest,
      signIn: (context) => signIn(context, app.base, fake, LOGIN),
      async stop() {
        await app.stop();
        await upstash.close();
      },
    };
  } catch (error) {
    await upstash.close();
    throw error;
  }
}

/** Each opens its page, signed in, and leaves it as the picture shows it. */
export const ACCOUNT_SCREENS = [
  {
    file: "reviews.png",
    async open(page) {
      await page.goto("/reviews", { waitUntil: "networkidle" });
      await page.getByRole("heading", { name: "Reviews", exact: true }).waitFor();
      await page.locator('main a[href^="/r/"]').first().waitFor();
    },
  },
  {
    file: "post-to-pull-request.png",
    async open(page, { newest }) {
      await page.goto(`/r/${newest}`, { waitUntil: "networkidle" });
      await page.locator('[data-phase="done"]').waitFor();
      await page.getByRole("button", { name: "Post to pull request" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("heading", { name: "Choose findings to post" }).waitFor();
      // What is still open is chosen already.
      await dialog.getByRole("button", { name: "Preview", exact: true }).click();
      await dialog.getByRole("heading", { name: "Check what will be posted" }).waitFor();
    },
  },
];
