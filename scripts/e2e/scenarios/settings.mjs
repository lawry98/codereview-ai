/** Settings of the account and of this browser, and deleting what is stored. */
import { reviewsOf } from "../lib/people-context.mjs";
import { openStart, pathOf } from "../lib/ui.mjs";

const plain = (text) => text.replace(/\s+/g, " ").trim();
const main = (page) => page.locator("main");
const openSettings = (page) => page.goto("/settings", { waitUntil: "networkidle" });
/** Keys that say something about an account. Its random epoch and the counters of the limits stay on purpose. */
const accountKeys = (people, id) => people.upstash.keys().filter((key) => key.startsWith(`acct:${id}:`) && !key.endsWith(":epoch"));

export const SETTINGS = [
  {
    name: "Settings: the default for a review, and this browser",
    async run({ check, people }) {
      await people.fresh();
      const { page, problems } = await people.visitor({ as: "octocat" });
      await openSettings(page);
      const text = plain(await main(page).innerText());
      check("it says who is signed in, and what is kept", ["You are signed in as octocat.", "Connected as octocat.", "The list keeps up to 300 reviews for 12 months.", "can be opened for 30 days."].every((part) => text.includes(part)), text.slice(0, 1_500));
      check("the own key is explained, and cannot be entered here", text.includes("never saved") && (await main(page).locator('input[type="password"], input[type="text"]').count()) === 0);
      const byDefault = main(page).getByRole("switch", { name: "Multi-agent review by default" });
      check.equal("multi-agent is off at first", await byDefault.isChecked(), false);
      await byDefault.click();
      await check.eventually("it is saved", async () => (await (await page.context().request.get("/api/account/settings")).json()).reviewMode, "multi-agent");
      await main(page).getByRole("radio", { name: "Dark" }).click();
      await check.eventually("the theme changes at once", () => page.evaluate(() => document.documentElement.classList.contains("dark")), true);

      await openStart(page);
      await check.eventually("the start page begins with it", () => page.getByRole("switch", { name: "Multi-agent review" }).isChecked(), true);
      const { page: phone } = await people.visitor({ as: "octocat" });
      await openStart(phone);
      await check.eventually("on another device as well", () => phone.getByRole("switch", { name: "Multi-agent review" }).isChecked(), true);

      await openSettings(page);
      const works = people.upstash.refuse(([name, key]) => name.toUpperCase() === "SET" && key.endsWith(":settings"));
      await byDefault.click();
      await check.eventually("not saved: it says so", async () => plain(await main(page).innerText()).includes("Not saved. Try again."), true);
      check.equal("and goes back", await byDefault.isChecked(), true);
      works();
      check.equal("no problems in the browser", problems.filter((problem) => !/status of 5/.test(problem)), []);
    },
  },
  {
    name: "Settings: delete the history, then everything",
    async run({ check, people }) {
      await people.fresh();
      const [send, mira] = [await people.client("octocat"), await people.client("mira-k")];
      const [review] = await reviewsOf(send);
      const { page, context } = await people.visitor({ as: "octocat" });
      await openSettings(page);
      await main(page).getByRole("button", { name: "Delete history" }).click();
      const dialog = page.getByRole("dialog");
      await check.eventually("the dialog says how much goes", async () => plain(await dialog.innerText()).includes("27 reviews, your notes on them and their share links are deleted. Links of reviews that are no longer in your list end by themselves within 30 days. What you posted to GitHub stays there. This cannot be undone."), true);
      check.equal("Cancel has the focus", await page.evaluate(() => document.activeElement?.textContent), "Cancel");
      await dialog.getByRole("button", { name: "Delete history" }).click();
      await check.eventually("it says when it is done", async () => plain(await main(page).innerText()).includes("Your history is deleted."), true);
      check.equal("the list is empty", (await reviewsOf(send)).length, 0);
      check.equal("the share links are gone", (await fetch(`${people.base}/r/${review.runId}`)).status, 404);
      check.equal("somebody else's reviews are still there", (await reviewsOf(mira)).length, 2);

      await people.histories.set("octocat", "typical");
      await main(page).getByRole("button", { name: "Delete account data" }).click();
      check("the second dialog says that it signs out", plain(await dialog.innerText()).includes("Your reviews, notes, share links and settings are deleted, and you are signed out on every device."));
      await dialog.getByRole("button", { name: "Delete account data" }).click();
      await check.eventually("the start page opens", () => pathOf(page), "/");
      check.equal("this browser has no session", (await context.cookies()).some(({ name }) => name === "cr_session"), false);
      check.equal("the other device is signed out", (await send("GET", "/api/account/history")).status, 401);
      check.equal("nothing about this account is stored", accountKeys(people, 583231), []);
      check.equal("nor one of its sessions, or its name", [people.upstash.keys().filter((key) => key.startsWith("sess:")).length > 0, people.upstash.dump().includes("octocat")], [true, false]);
      check.equal("the access on GitHub has ended", people.liveTokens("octocat").length, 0);
      check.equal("somebody else still has everything", [(await reviewsOf(mira)).length, accountKeys(people, 42007).length > 0], [2, true]);
    },
  },
  {
    name: "Settings: a deletion that stops half-way",
    async run({ check, people }) {
      await people.fresh();
      const { page } = await people.visitor({ as: "octocat" });
      await openSettings(page);
      const works = people.upstash.refuse(([name, key]) => name.toUpperCase() === "HDEL" && key.endsWith(":runs"));
      await main(page).getByRole("button", { name: "Delete account data" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Delete account data" }).click();
      await page.getByRole("heading", { level: 1, name: "Not everything is deleted" }).waitFor();
      check("the page does not say that the data is gone", !plain(await main(page).innerText()).includes("Your data is deleted"));
      check("something is still stored", accountKeys(people, 583231).length > 0);
      works();

      const { page: again } = await people.visitor({ as: "octocat" });
      await openSettings(again);
      await main(again).getByRole("button", { name: "Delete account data" }).click();
      await again.getByRole("dialog").getByRole("button", { name: "Delete account data" }).click();
      await check.eventually("a new sign-in and a second try remove the rest", () => accountKeys(people, 583231), []);
    },
  },
];
