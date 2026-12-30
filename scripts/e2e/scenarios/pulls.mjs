/** The person's repositories and pull requests, and a review from there in one step. */
import { PRIVATE_MARKER } from "../fixtures.mjs";
import { reviewsOf } from "../lib/people-context.mjs";
import { STEP_TIMEOUT_MS, waitForPhase, waitForShareId } from "../lib/ui.mjs";

const main = (page) => page.locator("main");
const plain = (text) => text.replace(/\s+/g, " ").trim();
const mainText = async (page) => plain(await main(page).innerText());
const list = (page, name) => page.getByRole("list", { name: `Pull requests of e2e-public/${name}` });
const rows = (page, name = "projects-api") => list(page, name).getByRole("listitem");
const choose = (page, name) => main(page).getByRole("button", { name: new RegExp(`^e2e-public/${name}\\b`) }).click();

export async function openPulls(page, query = "") {
  await page.goto(`/pulls${query}`, { waitUntil: "networkidle" });
  await main(page).getByRole("heading", { level: 1, name: "Pull requests" }).waitFor({ timeout: STEP_TIMEOUT_MS });
}

export const PULLS = [
  {
    name: "Pull requests: repositories, filters and more pages",
    async run({ check, people }) {
      await people.fresh();
      const { page, problems } = await people.visitor({ as: "octocat" });
      const answers = [];
      page.on("response", async (response) => {
        if (response.url().includes("/api/account/repositories")) answers.push(await response.text());
      });
      await openPulls(page);
      await rows(page, "projects-api").first().waitFor();
      check("the one with the last push is chosen, and says so in the address or the heading", (await mainText(page)).includes("e2e-public/projects-api"));
      const text = await mainText(page);
      check("private ones are only counted", text.includes("3 private repositories are not listed. Only public ones can be reviewed here."), text.slice(0, 900));
      check("a suspended installation is named", text.includes("The app is suspended for e2e-archive on GitHub."));
      const all = `${await page.content()} ${answers.join(" ")}`;
      check.equal("no name of a private one has left the server", ["ledger", "handbook", "vault", PRIVATE_MARKER].filter((word) => all.includes(word)), []);

      const open = await rows(page).count();
      check("the drafts are among the open ones", (await rows(page).filter({ hasText: "Draft" }).count()) > 0);
      await main(page).getByRole("checkbox", { name: "Drafts" }).click();
      await check.eventually("Drafts off: they are gone", () => rows(page).filter({ hasText: "Draft" }).count(), 0);
      await main(page).getByRole("checkbox", { name: "Drafts" }).click();
      const search = main(page).getByLabel("Search pull requests");
      await search.fill("rotate refresh");
      await check.eventually("search finds a title", () => rows(page).count(), 1);
      await search.fill("");
      const older = main(page).getByRole("button", { name: "Load older pull requests" });
      await older.click();
      await check.eventually("older ones are added to the end", async () => (await rows(page).count()) > open, true);
      await main(page).getByRole("group", { name: "State" }).getByRole("button", { name: "Closed" }).click();
      await check.eventually("closed ones are closed or merged", async () => {
        const shown = await rows(page).allInnerTexts();
        return shown.length > 0 && shown.every((row) => /Closed|Merged/.test(row));
      }, true);

      await choose(page, "web");
      await check.eventually("a repository without any says so", async () => /No (open |closed )?pull requests in e2e-public\/web\./.test(await mainText(page)), true);
      check.equal("the address names the repository", new URL(page.url()).searchParams.get("repo"), "e2e-public/web");
      await page.reload({ waitUntil: "networkidle" });
      await check.eventually("a reload keeps it", async () => (await mainText(page)).includes("in e2e-public/web."), true);
      await openPulls(page, "?repo=e2e-private/ledger");
      check("an address with a repository that is not in the list changes nothing", !(await mainText(page)).includes("ledger"));
      check.equal("no problems in the browser", problems, []);
    },
  },
  {
    name: "Pull requests: a review in one step",
    async run({ check, people }) {
      await people.fresh("none");
      const { page, problems } = await people.visitor({ as: "octocat" });
      await openPulls(page);
      await choose(page, "storefront");
      await rows(page, "storefront").first().waitFor();
      await main(page).getByRole("button", { name: /^Review #418/ }).click();
      await waitForPhase(page, "done");
      const id = await waitForShareId(page);
      check.equal("its result is the review of that pull request", plain(await page.getByRole("heading", { level: 1 }).innerText()), "e2e-public/storefront#418");
      check.equal("it is in the history", (await reviewsOf(await people.client("octocat"))).map(({ runId, mode }) => [runId, mode]), [[id, "single-agent"]]);

      await openPulls(page, "?repo=e2e-public/storefront");
      const row = rows(page, "storefront").filter({ hasText: "#418" });
      await check.eventually("the list knows the review", async () => plain(await row.innerText()).includes("Reviewed today, 4 findings"), true);
      check.equal("and links to it", await row.getByRole("link", { name: /Reviewed today/ }).getAttribute("href"), `/r/${id}`);
      check.equal("the button offers another one", await row.getByRole("button", { name: /^Review again/ }).count() + (await row.getByRole("button", { name: /^Review #418/ }).count()), 1);
      people.set("new-commit");
      await openPulls(page, "?repo=e2e-public/storefront");
      await check.eventually("after a new commit it says that, too", async () => plain(await row.innerText()).includes("New commits since the last review"), true);
      check.equal("no problems in the browser", problems, []);

      await page.goto("/?url=https://github.com/e2e-public/storefront/pull/418", { waitUntil: "networkidle" });
      await page.waitForTimeout(500);
      check.equal("no address starts a review by itself", await page.locator("[data-phase]").count(), 0);
    },
  },
  {
    name: "Pull requests: a sign-in at GitHub that has to be renewed",
    async run({ check, people }) {
      await people.fresh("none");
      // A token that is about to end is renewed before it is used.
      people.setTokenSeconds(200);
      const { page, problems } = await people.visitor({ as: "octocat" });
      const [first] = people.liveTokens("octocat");
      await openPulls(page);
      await rows(page).first().waitFor();
      const renewed = people.liveTokens("octocat");
      check.equal("one token works, and it is a new one", [renewed.length, renewed[0]?.accessToken !== first.accessToken], [1, true]);
      check.equal("no token can be read in the store", people.secrets().filter((secret) => people.upstash.dump().includes(secret)).length, 0);
      check.equal("no problems in the browser", problems, []);
    },
  },
  {
    name: "Pull requests: when there is nothing, or GitHub refuses",
    async run({ check, people }) {
      const says = async (label, page, ...parts) => {
        await check.eventually(`${label}: ${parts[0]}`, async () => {
          const text = await mainText(page);
          return parts.filter((part) => !text.includes(part));
        }, []);
      };
      await people.fresh("none");
      const { page: newcomer } = await people.visitor({ as: "newcomer" });
      await openPulls(newcomer);
      await says("no installation", newcomer, "Install the GitHub App on your repositories to choose a pull request here.", "No repositories yet");
      check.equal("no installation: the link leads to the app", await main(newcomer).getByRole("link", { name: /^Install the GitHub App/ }).first().getAttribute("href"), "https://github.com/apps/e2e-review/installations/new");

      const cases = [
        ["only private ones", { "only-private": "" }, ["No public repositories", "Your 3 connected repositories are private. This version reviews public repositories only."]],
        ["GitHub wants a new sign-in", { "token-refused": "" }, ["GitHub needs you to sign in again."]],
        ["GitHub limits requests", { "rate-limit": "" }, ["GitHub is limiting requests right now. Try again in a few minutes."]],
        ["GitHub is down", { down: "" }, ["Your repositories could not be loaded. Try again in a moment."]],
      ];
      for (const [label, switches, parts] of cases) {
        await people.fresh("none");
        const { page, problems } = await people.visitor({ as: "octocat" });
        for (const [name, value] of Object.entries(switches)) people.set(name, value);
        await openPulls(page);
        await says(label, page, ...parts);
        check.equal(`${label}: no problems in the browser`, problems.filter((problem) => !/status of 5/.test(problem)), []);
        if (label === "GitHub is down") {
          people.unset("down");
          await main(page).getByRole("button", { name: "Try again" }).click();
          await rows(page).first().waitFor();
          check("GitHub is down: Try again works once it is back", true);
        }
        await page.context().close();
      }

      await people.fresh("none");
      const { page } = await people.visitor({ as: "octocat" });
      await openPulls(page);
      await rows(page).first().waitFor();
      people.set("private", "e2e-public/docs");
      await choose(page, "docs");
      await says("turned private meanwhile", page, "e2e-public/docs is not public any more, or it is gone.");
    },
  },
];
