/** The whole way without a mouse: sign in, open a review from the list, note something, post it, sign out. */
import { pathOf, waitForPhase } from "../lib/ui.mjs";
import { openOwnReview } from "./notes.mjs";

const focused = (page) =>
  page.evaluate(() => {
    const element = document.activeElement;
    if (element === null || element === document.body) return "";
    return (element.getAttribute("aria-label") ?? element.closest("label")?.textContent ?? element.textContent ?? "").replace(/\s+/g, " ").trim();
  });

/** Presses Tab until something with this name has the focus. The number of steps, or -1 when it never gets there. */
async function tabTo(page, name, { max = 80, key = "Tab" } = {}) {
  for (let step = 0; step <= max; step += 1) {
    if (name.test(await focused(page))) return step;
    await page.keyboard.press(key);
  }
  return -1;
}

/** Whether what has the focus shows it: an outline, or a shadow in its place. */
const showsFocus = (page) =>
  page.evaluate(() => {
    const rings = [null, "::after"].map((part) => getComputedStyle(document.activeElement, part));
    return rings.some(({ outlineStyle, outlineWidth, boxShadow }) => (outlineStyle !== "none" && parseFloat(outlineWidth) > 0) || boxShadow !== "none");
  });

export const KEYBOARD = [
  {
    name: "Keyboard: from the sign-in to a posted review",
    async run({ check, people }) {
      // In this history, all findings are still open.
      await people.fresh("one");
      const { page, problems } = await people.visitor();
      /** Goes to a control, looks at its focus ring, and presses a key on it. */
      const press = async (label, name, key = "Enter", options) => {
        const steps = await tabTo(page, name, options);
        if (!check(`${label}: can be reached`, steps >= 0)) throw new Error(`${label} cannot be reached with Tab`);
        check(`${label}: shows the focus`, await showsFocus(page));
        await page.keyboard.press(key);
      };

      await page.goto("/evals", { waitUntil: "networkidle" });
      await page.getByRole("banner").getByRole("link", { name: "Sign in", exact: true }).waitFor();
      await press("Sign in", /^Sign in$/);
      await page.waitForURL("**/sign-in?**");
      await page.locator("main").getByRole("button", { name: "Sign in with GitHub" }).waitFor();
      await press("Sign in with GitHub", /^Sign in with GitHub$/);
      await page.waitForURL("https://github.com/login/oauth/authorize**");
      await tabTo(page, /^Authorize as octocat$/);
      await page.keyboard.press("Enter");
      await check.eventually("signed in, on the same page", () => pathOf(page), "/evals");
      await page.getByRole("banner").getByRole("link", { name: "Reviews", exact: true }).waitFor();

      await press("Reviews in the header", /^Reviews$/);
      await page.waitForURL("**/reviews");
      await page.locator("main li").filter({ has: page.locator("time") }).first().waitFor();
      await press("the first review", /^Checkout totals/);
      await waitForPhase(page, "done");
      await page.getByRole("button", { name: "Post to pull request" }).waitFor();

      await page.keyboard.press("j");
      await page.keyboard.press("Enter");
      await check.eventually("Enter goes from the list to the note", () => page.evaluate(() => document.activeElement?.hasAttribute("data-finding-heading")), true);
      await press("Resolve", /^Resolve$/, "Space");
      await check.eventually("the focus stays on the button", () => focused(page), "Reopen");
      await page.keyboard.press("Space");
      await check.eventually("which opens the finding again", () => focused(page), "Resolve");

      await press("Post to pull request", /^Post to pull request$/, "Enter", { key: "Shift+Tab" });
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("heading", { name: "Choose findings to post" }).waitFor();
      await press("Preview", /^Preview$/);
      await check.eventually("the next step has the focus on its title", () => focused(page), "Check what will be posted");
      await press("Post", /^Post \d+ findings?$/);
      await dialog.getByRole("heading", { name: "Posted", exact: true }).waitFor();
      check.equal("it is on GitHub", people.github.reviews.length, 1);
      await press("Done", /^Done$/);
      await check.eventually("the focus is back where it was", () => focused(page), "Post to pull request");

      await press("the menu of the account", /^Account, octocat$/, "Enter", { key: "Shift+Tab" });
      await page.getByRole("menuitem", { name: "Sign out" }).waitFor();
      await page.keyboard.press("End");
      await check.eventually("the menu goes by arrow keys", () => focused(page), "Sign out");
      await page.keyboard.press("Enter");
      await check.eventually("signed out", () => pathOf(page), "/");
      check.equal("no problems in the browser", problems, []);
    },
  },
  {
    name: "Keyboard: on a review in a low window, no bar has the focus out of sight",
    async run({ check, people }) {
      await people.fresh();
      for (const [width, height] of [[1280, 440], [812, 375]]) {
        const { page } = await people.visitor({ as: "octocat", viewport: { width, height } });
        await openOwnReview(people, page);
        const files = page.locator('section[aria-label="Source"] h3 button[aria-expanded]');
        const hidden = [];
        for (const file of await files.all()) {
          // Scrolled a little into the file, with the focus on the control after its bar.
          await file.evaluate((bar) => {
            const stops = [...document.querySelectorAll('section[aria-label="Source"] :is(a[href], button, summary, [tabindex="0"])')].filter((element) => element.getClientRects().length > 0);
            stops[stops.indexOf(bar) + 1]?.focus({ preventScroll: true });
            window.scrollBy(0, bar.getBoundingClientRect().top - 4);
          });
          await page.keyboard.press("Shift+Tab");
          const { isThere, name, top } = await file.evaluate((bar) => ({ isThere: document.activeElement === bar, name: bar.textContent, top: Math.round(bar.getBoundingClientRect().top) }));
          if (!isThere) throw new Error(`${name} does not get the focus`);
          if (top < 43) hidden.push([name, top]);
        }
        check(`${width} x ${height}: there are files`, (await files.count()) > 3);
        check.equal(`${width} x ${height}: going back to the bar of a file shows it`, hidden, []);
      }
      const { page: low } = await people.visitor({ as: "octocat", viewport: { width: 320, height: 256 } });
      await openOwnReview(people, low);
      const bar = low.getByRole("navigation", { name: "Findings" });
      const before = await low.evaluateHandle(() => {
        const stops = [...document.querySelectorAll('a[href], button, summary, [tabindex="0"]')].filter((element) => element.getClientRects().length > 0);
        return stops[stops.findIndex((element) => element.closest('nav[aria-label="Findings"]')) - 1];
      });
      // At the bottom of the window, so the bar comes in from below.
      await before.evaluate((element) => {
        element.focus({ preventScroll: true });
        window.scrollBy(0, document.querySelector('nav[aria-label="Findings"]').getBoundingClientRect().top - innerHeight + 10);
      });
      await low.keyboard.press("Tab");
      check.equal("320 x 256: the bar that walks the findings has the focus", await bar.evaluate((nav) => nav.contains(document.activeElement)), true);
      check("320 x 256: and all of its button is in the window", await low.evaluate(() => document.activeElement.getBoundingClientRect().bottom <= innerHeight + 1), await low.evaluate(() => `${document.activeElement.getBoundingClientRect().bottom}`));
    },
  },
];
