/** The list of reviews with its figures and chart, and how a review gets into it. */
import { EXPECTED } from "../fixtures.mjs";
import { PHONE } from "../lib/browser.mjs";
import { reviewsOf } from "../lib/people-context.mjs";
import { allText, goBack, openStart, pathOf, runDetails, submitUrl, waitForPhase, waitForShareId } from "../lib/ui.mjs";

const { storefront } = EXPECTED;
const WEEK = 7 * 86_400_000;

const main = (page) => page.locator("main");
const plain = (text) => text.replace(/\s+/g, " ").trim();
const mainText = async (page) => plain(await main(page).innerText());
export const openReviews = async (page) => {
  await page.goto("/reviews", { waitUntil: "networkidle" });
  await main(page).getByRole("heading", { level: 1, name: "Reviews" }).waitFor();
};
/** The rows of the list. Each has a time, which no other list on the page has. */
const rows = (page) => main(page).locator("li").filter({ has: page.locator("time") });

/** Figures of the sheet: `{ reviews: 24, findings: 40, handled: 14 }`. */
const figures = (page) =>
  main(page)
    .locator("dl > div, dl > *:has(dt)")
    .evaluateAll((items) => Object.fromEntries(items.map((item) => [item.querySelector("dt")?.textContent.trim(), Number(item.querySelector("dd")?.textContent.replace(/\D/g, ""))])));

/** The same figures, counted here from what the server sends: whole weeks, Monday first, the current one included. */
function count(items, weeks) {
  const now = new Date();
  const monday = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - ((now.getUTCDay() + 6) % 7));
  const shown = items.filter(({ createdAt }) => Date.parse(createdAt) >= monday - (weeks - 1) * WEEK);
  const real = shown.filter(({ simulated }) => !simulated);
  const sum = (read) => real.reduce((total, item) => total + read(item), 0);
  return {
    shown: shown.length,
    failed: real.filter(({ status }) => status === "error").length,
    simulated: shown.length - real.length,
    known: real.filter(({ costUsd }) => costUsd !== null).length,
    usd: sum(({ costUsd }) => costUsd ?? 0),
    critical: sum(({ critical }) => critical),
    warning: sum(({ warning }) => warning),
    info: sum(({ info }) => info),
    figures: { reviews: real.length, findings: sum((item) => item.critical + item.warning + item.info), handled: sum((item) => item.resolved + item.dismissed) },
  };
}

export const HISTORY = [
  {
    name: "Reviews: figures, chart and list agree",
    async run({ check, people }) {
      await people.fresh();
      const items = await reviewsOf(await people.client("octocat"));
      const { page, problems } = await people.visitor({ as: "octocat" });
      await openReviews(page);

      for (const [period, weeks] of [["13 weeks", 13], ["5 weeks", 5]]) {
        const expected = count(items, weeks);
        await main(page).getByRole("group", { name: "Period" }).getByRole("button", { name: period }).click();
        await check.eventually(`${period}: the figures are those of the reviews`, () => figures(page), expected.figures);
        check.equal(`${period}: the list has the same reviews`, await rows(page).count(), expected.shown);
        const text = await mainText(page);
        check(`${period}: the cost names how many reviews it is for`, text.includes(`About $${expected.usd.toFixed(2)} at list price for ${expected.known} of ${expected.figures.reviews} reviews.`), text.slice(0, 500));
        if (expected.failed > 0) check(`${period}: failed reviews are named`, text.includes(`${expected.failed} review${expected.failed === 1 ? "" : "s"} failed.`));
        check(`${period}: simulated ones are listed but not counted`, new RegExp(`${expected.simulated} simulated reviews? (is|are) listed but not counted\\.`).test(text) === expected.simulated > 0);

        const table = main(page).locator("details").filter({ hasText: "Show as a table" });
        if ((await table.getAttribute("open")) === null) await table.locator("summary").click();
        const cells = await table.locator("tbody tr").evaluateAll((all) => all.map((row) => [...row.querySelectorAll("td")].map((cell) => Number(cell.textContent.replace(/\D/g, "") || 0))));
        const total = (column) => cells.reduce((sum, row) => sum + row[column], 0);
        check.equal(`${period}: one row a week`, cells.length, weeks);
        check.equal(`${period}: the table adds up to the figures`, [total(0), total(1), total(2), total(3), total(4)], [expected.figures.reviews, expected.critical, expected.warning, expected.info, expected.figures.findings]);
        const label = (await main(page).getByRole("img", { name: /^Findings per week/ }).getAttribute("aria-label")) ?? "";
        check(`${period}: the chart says the same in words`, [`${expected.critical} critical`, `${expected.warning} warning`, `${expected.info} info`, `${expected.figures.reviews} reviews`].every((part) => label.includes(part)), label);
      }
      check.equal("no problems in the browser", problems, []);
    },
  },
  {
    name: "Reviews: rows, search and repository",
    async run({ check, people }) {
      await people.fresh();
      const { page } = await people.visitor({ as: "octocat" });
      await openReviews(page);
      const list = rows(page);
      const first = plain(await list.first().innerText());
      check("the newest is first, with its title as text", first.includes('Checkout totals <img src=x onerror="window.__pwned=1">'), first);
      check.equal("no title ran as code", await page.evaluate(() => window.__pwned ?? null), null);
      check("a row has the facts of its review", ["e2e-public/storefront#418", "About $0.03", "2 handled"].every((part) => first.includes(part)), first);
      check("a review that failed says so", (await list.filter({ hasText: "projects-api#414" }).innerText()).includes("Failed"));
      const expired = list.filter({ hasText: "No longer available" });
      check("reviews whose link has ended are there", (await expired.count()) > 0);
      check.equal("but lead nowhere", await expired.getByRole("link").count(), 0);
      check("and the page says how long a review can be opened", (await mainText(page)).includes("Reviews stay in this list for 12 months and can be opened for 30 days."));
      check("a demo has the name of its example", (await list.filter({ hasText: "Product search endpoint" }).count()) > 0);

      const search = main(page).getByRole("textbox", { name: "Search reviews" }).or(main(page).getByRole("searchbox", { name: "Search reviews" }));
      await search.fill("rotate refresh");
      await check.eventually("search finds a title", () => rows(page).count(), 1);
      await search.fill("nothing has this name");
      await check.eventually("search finds nothing, and says so", async () => (await mainText(page)).includes("No reviews match this search."), true);
      await main(page).getByRole("button", { name: "Clear search" }).click();
      await check.eventually("the list is whole again", async () => (await rows(page).count()) > 20, true);

      const choice = main(page).getByRole("button", { name: /^e2e-public\/projects-api/ });
      const [, number] = /(\d+) reviews?/.exec(plain(await choice.innerText())) ?? [];
      await choice.click();
      await check.eventually("a repository has as many reviews as its row says", async () => (await figures(page)).reviews, Number(number));
      check.equal("and only its own are listed", await rows(page).filter({ hasNotText: "projects-api" }).count(), await rows(page).filter({ hasText: "Rotate refresh" }).filter({ hasNotText: "projects-api" }).count());

      await rows(page).filter({ hasText: "Rotate refresh" }).getByRole("link").first().click();
      await waitForPhase(page, "done");
      check("a row opens its review", pathOf(page).startsWith("/r/"));
    },
  },
  {
    name: "Reviews: none, one, a week, only simulated ones, and 300",
    async run({ check, people }) {
      const states = {
        none: async (page, text) => {
          check("none: it says what to do", text.includes("No reviews yet") && text.includes("Enter an address on the start page, or choose one of your pull requests."), text);
          check.equal("none: and leads there", await main(page).getByRole("link", { name: "Start a review" }).getAttribute("href"), "/");
          check.equal("none: no figures", await main(page).locator("dl").count(), 0);
        },
        one: async (page, text) => {
          check("one: no chart of a single week", text.includes("The only review is from") && text.includes("The chart appears once there are reviews in two weeks."), text);
          check.equal("one: it is in the list", await rows(page).count(), 1);
        },
        simulated: async (page, text) => {
          check("only simulated ones: they are counted, and called so", (await figures(page)).reviews === 9 && /Simulated/.test(text), text.slice(0, 400));
          check("only simulated ones: no cost", !text.includes("at list price"));
        },
        full: async (page) => {
          await main(page).getByRole("group", { name: "Period" }).getByRole("button", { name: "12 months" }).click();
          await check.eventually("300: fifty at first", () => rows(page).count(), 50);
          await main(page).getByRole("button", { name: "Show 50 more" }).click();
          await check.eventually("300: fifty more on request", () => rows(page).count(), 100);
          const focused = await page.evaluate(() => document.activeElement?.closest("li") !== null && [...document.querySelectorAll("li:has(time)")].indexOf(document.activeElement.closest("li")));
          check.equal("300: the first new one has the focus", focused, 50);
        },
      };
      for (const [state, look] of Object.entries(states)) {
        await people.fresh(state);
        const { page, problems } = await people.visitor({ as: "octocat" });
        await openReviews(page);
        await look(page, await mainText(page));
        check.equal(`${state}: no problems in the browser`, problems, []);
        await page.context().close();
      }
    },
  },
  {
    name: "Reviews: Back from a review finds the list as it was",
    async run({ check, people }) {
      await people.fresh("full");
      const { page, problems } = await people.visitor({ as: "octocat" });
      await openReviews(page);
      const period = (name) => main(page).getByRole("group", { name: "Period" }).getByRole("button", { name });
      await period("12 months").click();
      await main(page).getByRole("button", { name: /^e2e-public\/projects-api/ }).click();
      await main(page).getByRole("button", { name: "Show 50 more" }).click();
      await check.eventually("a longer list of one repository", () => rows(page).count(), 100);
      const last = rows(page).filter({ has: page.getByRole("link") }).last();
      const title = await last.getByRole("link").innerText();
      await last.evaluate((row) => row.scrollIntoView({ block: "center" }));
      const top = await page.evaluate(() => scrollY);
      await last.getByRole("link").click();
      await waitForPhase(page, "done");
      await goBack(page);
      await check.eventually("the same rows are there", () => rows(page).count(), 100);
      check.equal("the period is the same", await period("12 months").getAttribute("aria-pressed"), "true");
      await check.eventually("the page is where it was", async () => Math.abs((await page.evaluate(() => scrollY)) - top) < 4, true);
      check.equal("the review that was opened has the focus", await page.evaluate(() => document.activeElement?.textContent), title);
      check.equal("nothing of it is in the address", await page.evaluate(() => location.pathname + location.search + location.hash), "/reviews");
      await page.getByRole("banner").getByRole("link", { name: "Reviews", exact: true }).click();
      // The router writes the entry anew. Nothing on the page shows when that is over.
      await page.waitForTimeout(1000);
      await page.reload({ waitUntil: "networkidle" });
      await check.eventually("a press on Reviews in the header does not make a reload forget the period", () => period("12 months").getAttribute("aria-pressed"), "true");
      check.equal("no problems in the browser", problems, []);
    },
  },
  {
    name: "Reviews: deleting one",
    async run({ check, people }) {
      await people.fresh();
      const send = await people.client("octocat");
      const [review] = await reviewsOf(send);
      const { page } = await people.visitor({ as: "octocat" });
      await openReviews(page);
      const before = await rows(page).count();
      check.equal("its share link works", (await fetch(`${people.base}/r/${review.runId}`)).status, 200);

      const row = rows(page).first();
      await row.hover();
      await row.getByRole("button", { name: /^Delete the review of e2e-public\/storefront#418/ }).click();
      const dialog = page.getByRole("dialog", { name: "Delete this review?" });
      check("the dialog says what goes", plain(await dialog.innerText()).includes("This deletes the findings and your notes. The share link stops working for everyone. What you posted to GitHub stays there. This cannot be undone."));
      check.equal("Cancel has the focus", await page.evaluate(() => document.activeElement?.textContent), "Cancel");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      check.equal("Esc deletes nothing", (await reviewsOf(send)).length, 27);
      await row.hover();
      await row.getByRole("button", { name: /^Delete the review of/ }).click();
      await dialog.getByRole("button", { name: "Delete review" }).click();
      await check.eventually("the row is gone", () => rows(page).count(), before - 1);
      await check.eventually("the focus is on the next one", () => page.evaluate(() => [...document.querySelectorAll("li:has(time)")].indexOf(document.activeElement?.closest("li"))), 0);
      check.equal("the share link is gone", (await fetch(`${people.base}/r/${review.runId}`)).status, 404);
      check.equal("nothing in the store names it any more", people.upstash.dump().includes(review.runId), false);
    },
  },
  {
    name: "Reviews: a new one is added, and only for who is signed in",
    async run({ check, people }) {
      await people.fresh("none");
      const { page: stranger } = await people.visitor();
      await openStart(stranger);
      await submitUrl(stranger, storefront.url);
      await waitForPhase(stranger, "done");
      const foreignId = await waitForShareId(stranger);

      const { page, problems } = await people.visitor({ as: "octocat", viewport: PHONE });
      await openStart(page);
      await submitUrl(page, storefront.url);
      await waitForPhase(page, "done");
      const id = await waitForShareId(page);
      check("the run details say where it is", /your reviews/.test((await runDetails(page))["Your reviews"] ?? ""));
      const items = await reviewsOf(await people.client("octocat"));
      check.equal("it is in the list, the one of the stranger is not", items.map(({ runId }) => runId), [id]);
      check("the store does not name the stranger's run in an account", !JSON.stringify(JSON.parse(people.upstash.dump()).filter(([key]) => key.startsWith("acct:"))).includes(foreignId));
      await openReviews(page);
      check.equal("the page has it, too", await rows(page).count(), 1);
      check("as a simulated one, which it is", (await mainText(page)).includes("Simulated"));
      check.equal("no problems in the browser", problems, []);
    },
  },
  {
    name: "A review that cannot be saved",
    async run({ check, people }) {
      await people.fresh("none");
      const works = people.upstash.refuse(([name, key]) => name.toUpperCase() === "SET" && key.startsWith("run:"));
      try {
        const { page } = await people.visitor({ as: "octocat" });
        await openStart(page);
        await submitUrl(page, storefront.url);
        await waitForPhase(page, "done");
        await check.eventually("the run details say so", async () => (await runDetails(page)).Link, "Not saved. This review is only in this tab.");
        check.equal("the address stays that of the start page", pathOf(page).split("#")[0], "/");
        check.equal("there is no link to copy", await page.getByRole("button", { name: "Copy link" }).count(), 0);
        check("the findings are there all the same", (await page.locator("aside li[data-finding-id]").count()) > 0);
        check.equal("and it is not in the history", (await reviewsOf(await people.client("octocat"))).length, 0);
        check("nothing of an account is offered for it", !(await allText(page)).includes("Post to pull request"));
      } finally {
        works();
      }
    },
  },
];
