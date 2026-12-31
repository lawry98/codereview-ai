/** Posting findings to a pull request: only what was shown, once, and with an answer for everything that goes wrong. */
import { openFinding, pathOf, reviewUrl, waitForPhase, waitForShareId } from "../lib/ui.mjs";
import { openOwnReview } from "./notes.mjs";

const plain = (text) => text.replace(/\s+/g, " ").trim();
const dialogOf = (page) => page.getByRole("dialog");
const alertOf = (page) => dialogOf(page).getByRole("alert").filter({ hasText: /\S/ });

async function openDialog(people, page) {
  await openOwnReview(people, page);
  await page.getByRole("button", { name: "Post to pull request" }).click();
  await dialogOf(page).getByRole("heading", { name: "Choose findings to post" }).waitFor();
}

async function preview(page) {
  await dialogOf(page).getByRole("button", { name: "Preview", exact: true }).click();
  await dialogOf(page).getByRole("heading", { name: "Check what will be posted" }).waitFor();
}

const post = (page) => dialogOf(page).getByRole("button", { name: /^Post \d+ findings?$/ });

export const POSTING = [
  {
    name: "Posting: exactly what the preview shows, once",
    async run({ check, people }) {
      await people.fresh();
      const { page, problems } = await people.visitor({ as: "octocat" });
      await openDialog(people, page);
      const dialog = dialogOf(page);
      const boxes = dialog.getByRole("checkbox");
      check.equal("open findings are ticked, handled ones are not", await boxes.evaluateAll((all) => all.map((box) => box.checked)), [true, false, false, true]);
      check("it says where they go", plain(await dialog.innerText()).includes("They go to e2e-public/storefront#418 as one review from you. You see the exact text first."));
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      check.equal("Esc posts nothing", people.github.posts.length, 0);
      check.equal("and gives the focus back", await page.evaluate(() => document.activeElement?.textContent), "Post to pull request");

      await page.getByRole("button", { name: "Post to pull request" }).click();
      await boxes.nth(1).press("Space");
      await preview(page);
      const described = plain(await dialog.innerText());
      check("the preview names the place, the person, and what can happen", ["e2e-public/storefront#418", "@octocat", "Bots on this repository can react to it."].every((part) => described.includes(part)), described.slice(0, 400));
      const texts = await dialog.locator("pre").allTextContents();
      check.equal("nothing is posted yet", people.github.posts.length, 0);
      check.equal("one text for the review and one for each line", texts.length, 3);

      people.set("post", "slow");
      await post(page).evaluate((button) => (button.click(), button.click()));
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      check.equal("while it posts, Esc does not close it", await dialog.count(), 1);
      await dialog.getByRole("heading", { name: "Posted", exact: true }).waitFor({ timeout: 20_000 });
      const { reviews, posts } = people.github;
      check.equal("a double click posts once", [posts.length, reviews.length], [1, 1]);
      const [review] = reviews;
      check.equal("by the person who is signed in", review.login, "octocat");
      check.equal("what arrived is what was shown", [review.body, ...review.comments.map(({ body }) => body)].map((body) => body.trim()), texts.map((shown) => shown.trim()));
      check.equal("the places are those of the findings", review.comments.map(({ path, line }) => `${path}:${line}`).sort(), ["src/api/orders.ts:6", "src/config/deploy.ts:5"].sort());
      const everything = [review.body, ...review.comments.map(({ body }) => body)].join("\n");
      check("no link to the review here, and no id of it", !everything.includes("/r/") && !everything.includes(new URL(page.url()).pathname.slice(3)));
      check.equal("no text gives a command or names somebody", everything.split("\n").filter((line) => /^\s*\/[a-z]/i.test(line) || /@[a-z0-9]/i.test(line)), []);
      check.equal("the way to GitHub", await dialog.getByRole("link", { name: /Open the review on GitHub/ }).getAttribute("href"), review.url);

      await dialog.getByRole("button", { name: "Done" }).click();
      const note = await openFinding(page, "f1");
      await check.eventually("the finding says that it is posted", async () => plain(await note.innerText()).includes("Posted to the pull request."), true);
      await page.reload({ waitUntil: "networkidle" });
      await page.getByRole("button", { name: "Post to pull request" }).click();
      await check.eventually("after a reload it cannot be chosen again", async () => dialogOf(page).getByRole("checkbox").first().isDisabled(), true);
      check("and says why", plain(await dialog.innerText()).includes("Already posted"));
      check.equal("no problems in the browser", problems, []);
    },
  },
  {
    name: "Posting: when it does not work",
    async run({ check, people }) {
      /** What is switched on before the preview or after it, what the dialog then says, and what it offers. */
      const cases = [
        { name: "a new commit", before: { "new-commit": "" }, says: "The pull request has new commits since this review. Review it again to post.", offers: "Review it again" },
        { name: "a new commit after the preview", after: { "new-commit": "" }, says: "Nothing was posted. The pull request has new commits since this review. Review it again to post.", offers: "Review it again" },
        { name: "renamed", before: { renamed: "" }, says: "This repository was renamed or moved. Review it under its new name to post.", offers: "Review it again" },
        { name: "turned private", before: { private: "" }, says: "Only public repositories can be used here.", offers: null },
        { name: "the app is not installed", before: { "no-installation": "" }, says: "The GitHub App is not installed on e2e-public/storefront. Somebody who manages that repository has to install it.", offers: "Install the GitHub App" },
        { name: "GitHub wants a new sign-in", before: { "token-refused": "" }, says: "GitHub needs you to sign in again.", offers: "Sign in again" },
        { name: "GitHub does not allow it", after: { post: "403" }, says: "Nothing was posted. GitHub does not let you review this pull request.", offers: null },
        { name: "GitHub limits requests", after: { post: "429" }, says: "Nothing was posted. GitHub is limiting requests right now. Try again in a few minutes.", offers: "Try again" },
        { name: "a redirect", after: { post: "307" }, says: "Nothing was posted. This repository was renamed or moved. Review it under its new name to post.", offers: "Open the pull request" },
        { name: "no clear answer", after: { post: "drop" }, says: "GitHub did not confirm the review. Check the pull request before you try again.", offers: "Open the pull request", unclear: true },
      ];
      for (const { name, before = {}, after = {}, says, offers, unclear = false } of cases) {
        await people.fresh("one");
        const { page, problems } = await people.visitor({ as: "octocat" });
        await openDialog(people, page);
        for (const [key, value] of Object.entries(before)) people.set(key, value);
        if (Object.keys(after).length > 0) {
          await preview(page);
          for (const [key, value] of Object.entries(after)) people.set(key, value);
          await post(page).click();
        } else {
          await dialogOf(page).getByRole("button", { name: "Preview", exact: true }).click();
        }
        await check.eventually(`${name}: says why`, async () => plain(await alertOf(page).first().innerText()), says);
        const dialog = dialogOf(page);
        if (offers !== null) {
          const way = dialog.getByRole("button", { name: offers }).or(dialog.getByRole("link", { name: new RegExp(`^${offers}`) }));
          check.equal(`${name}: offers "${offers}"`, await way.count(), 1);
        }
        check.equal(`${name}: nothing was posted`, people.github.reviews.length, 0);
        check.equal(`${name}: nothing to press twice`, unclear ? await dialog.getByRole("button", { name: /^(Try again|Post \d)/ }).count() : 0, 0);
        if (unclear) {
          await page.reload({ waitUntil: "networkidle" });
          const note = await openFinding(page, "f1");
          await check.eventually(`${name}: the finding says so, too`, async () => plain(await note.innerText()).includes("GitHub did not confirm this post. Check the pull request"), true);
        }
        check.equal(`${name}: no problems in the browser`, problems.filter((problem) => !/status of 5/.test(problem)), []);
        await page.context().close();
      }
    },
  },
  {
    name: "Posting: lines that GitHub refuses, and an answer that is lost",
    async run({ check, people }) {
      await people.fresh("one");
      const { page } = await people.visitor({ as: "octocat" });
      await openDialog(people, page);
      await preview(page);
      people.set("post", "422");
      await post(page).click();
      await check.eventually("refused lines: it offers one comment instead", async () => plain(await alertOf(page).first().innerText()), "Nothing was posted. GitHub did not accept the line comments. Preview them in one comment instead.");
      people.unset("post");
      await dialogOf(page).getByRole("button", { name: "Preview in one comment" }).click();
      await check.eventually("the new preview is one text", () => dialogOf(page).locator("pre").count(), 1);
      await post(page).click();
      await dialogOf(page).getByRole("heading", { name: "Posted", exact: true }).waitFor();
      const [review] = people.github.reviews;
      check.equal("it arrives as one text", [people.github.reviews.length, review.comments.length], [1, 0]);

      for (const lost of ["500-stored", "drop-stored"]) {
        await people.fresh("one");
        const { page: other } = await people.visitor({ as: "octocat" });
        await openDialog(people, other);
        await preview(other);
        people.set("post", lost);
        await post(other).click();
        await dialogOf(other).getByRole("heading", { name: "Posted", exact: true }).waitFor({ timeout: 20_000 });
        check.equal(`${lost}: the app finds the review that arrived, and posts no second one`, [people.github.posts.length, people.github.reviews.length], [1, 1]);
      }
    },
  },
  {
    name: "Posting: a low window, as with strong zoom",
    async run({ check, people }) {
      await people.fresh("one");
      const { page } = await people.visitor({ as: "octocat", viewport: { width: 320, height: 256 } });
      await openDialog(people, page);
      const dialog = dialogOf(page);
      await dialog.getByRole("button", { name: "Preview", exact: true }).press("Enter");
      await dialog.getByRole("heading", { name: "Check what will be posted" }).waitFor();
      check.equal("the title of the new step has the focus, and shows it", await page.evaluate(() => [document.activeElement?.textContent, getComputedStyle(document.activeElement).outlineStyle]), ["Check what will be posted", "solid"]);
      const inView = async (what) => {
        await what.scrollIntoViewIfNeeded();
        return what.evaluate((element) => {
          const { top, bottom } = element.getBoundingClientRect();
          return top >= 0 && bottom <= innerHeight + 1;
        });
      };
      check("all of the window is for the text: head and foot scroll with it", await dialog.evaluate((element) => element.scrollHeight > element.clientHeight && getComputedStyle(element).overflowY === "auto"));
      check("the button can be reached", await inView(post(page)));
      people.set("post", "403");
      await post(page).click();
      await alertOf(page).first().waitFor();
      check("a refusal can be read", await inView(alertOf(page).first()));
    },
  },
  {
    name: "Posting: what somebody who signs in on a finished review is told",
    async run({ check, people }) {
      await people.fresh("one");
      const { page, problems } = await people.visitor();
      await reviewUrl(page, "https://github.com/e2e-public/storefront/pull/418");
      await waitForShareId(page);
      const old = pathOf(page);
      await page.getByRole("banner").getByRole("link", { name: "Sign in" }).click();
      await page.getByRole("button", { name: "Sign in with GitHub" }).click();
      await page.getByRole("link", { name: "Authorize as octocat" }).click();
      await page.getByText("This review was not started while you were signed in").waitFor();
      check.equal("back at the same address", pathOf(page), old);
      await page.getByRole("button", { name: "Review it again" }).click();
      await page.waitForURL((url) => url.pathname.startsWith("/r/") && !old.startsWith(url.pathname), { timeout: 20_000 });
      await page.getByRole("button", { name: "Post to pull request" }).waitFor();
      check("the new one is theirs", !plain(await page.locator("aside").innerText()).includes("not started while"));
      check.equal("no problems in the browser", problems, []);
    },
  },
  {
    name: "Posting: review it again after a new commit",
    async run({ check, people }) {
      await people.fresh("one");
      const { page } = await people.visitor({ as: "octocat" });
      await openDialog(people, page);
      const old = pathOf(page).split("#")[0];
      people.set("new-commit");
      await dialogOf(page).getByRole("button", { name: "Preview", exact: true }).click();
      await dialogOf(page).getByRole("button", { name: "Review it again" }).click();
      await page.waitForURL((url) => url.pathname.startsWith("/r/") && url.pathname !== old, { timeout: 20_000 });
      await waitForPhase(page, "done");
      await page.getByRole("button", { name: "Post to pull request" }).click();
      await preview(page);
      await post(page).click();
      await dialogOf(page).getByRole("heading", { name: "Posted", exact: true }).waitFor();
      check.equal("the new review can be posted", people.github.reviews.length, 1);
    },
  },
];
