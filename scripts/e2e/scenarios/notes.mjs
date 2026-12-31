/** What somebody notes on their own review: status, comments, keys and filters. And who else can read it: nobody. */
import { reviewsOf } from "../lib/people-context.mjs";
import { allText, goBack, openFinding, sidewaysScroll, waitForPhase } from "../lib/ui.mjs";

const plain = (text) => text.replace(/\s+/g, " ").trim();
const listRow = (page, id) => page.locator(`aside li[data-finding-id="${id}"]`);
const rowText = async (page, id) => plain(await listRow(page, id).innerText());
const notesOf = (note) => note.getByRole("heading", { name: "Your notes" });

/** A comment that tries to be more than text, with a word in it that is nowhere else. */
const MARKER = "zebra-crossing-note";
const COMMENT = `${MARKER} <img src=x onerror="window.__pwned=9">\n[link](javascript:alert(1)) \u202Eetar`;

export async function openOwnReview(people, page, index = 0, login = "octocat") {
  const review = (await reviewsOf(await people.client(login)))[index];
  await page.goto(`/r/${review.runId}`, { waitUntil: "networkidle" });
  await waitForPhase(page, "done");
  return review.runId;
}

export const NOTES = [
  {
    name: "Notes: resolve, dismiss, comment, and find it all again",
    async run({ check, people }) {
      await people.fresh("one");
      const { page, problems } = await people.visitor({ as: "octocat" });
      const id = await openOwnReview(people, page);
      const note = await openFinding(page, "f1");
      await notesOf(note).waitFor();
      check("the note says who can read this", plain(await note.innerText()).includes("Only you can see your notes."));

      await note.getByRole("button", { name: "Resolve" }).click();
      await check.eventually("resolved: the list says so", async () => /Resolved/.test(await rowText(page, "f1")), true);
      await note.getByRole("button", { name: "Reopen" }).waitFor();
      check.equal("the pressed button is now Reopen, and keeps the focus", await page.evaluate(() => document.activeElement?.textContent), "Reopen");

      await note.getByRole("button", { name: "Add a comment" }).click();
      const field = note.getByRole("textbox", { name: "Comment" });
      check.equal("the comment field has the focus", await field.evaluate((element) => element === document.activeElement), true);
      await note.getByRole("button", { name: "Save comment" }).click();
      await check.eventually("an empty comment is not saved", async () => plain(await note.innerText()).includes("Write something first."), true);
      await field.fill(COMMENT);
      await page.keyboard.press("Control+Enter");
      const comments = note.getByRole("list", { name: "Your comments" }).getByRole("listitem");
      await check.eventually("Ctrl+Enter saves a comment", () => comments.count(), 1);
      const shown = await comments.first().innerText();
      check("it is shown as text", shown.includes(MARKER) && shown.includes('<img src=x onerror="window.__pwned=9">'), shown);
      check.equal("and did not run", [await page.evaluate(() => window.__pwned ?? null), await comments.locator("img, a").count()], [null, 0]);

      await openFinding(page, "f2");
      await page.keyboard.press("d");
      await check.eventually("the key d dismisses", async () => /Dismissed/.test(await rowText(page, "f2")), true);
      await page.keyboard.press("r");
      await check.eventually("the key r resolves instead", async () => /Resolved/.test(await rowText(page, "f2")), true);
      // The list changes at once. A reload before the server has it too would take the change back.
      const isStored = page.waitForResponse(async (response) => /\/f2\/status$/.test(response.url()) && (await response.json()).status === "open");
      await page.keyboard.press("r");
      await check.eventually("and opens it again", async () => /Resolved|Dismissed/.test(await rowText(page, "f2")), false);
      await isStored;

      await page.reload({ waitUntil: "networkidle" });
      await check.eventually("after a reload the status is still there", async () => /Resolved/.test(await rowText(page, "f1")), true);
      const again = await openFinding(page, "f1");
      await check.eventually("and the comment", () => again.getByRole("list", { name: "Your comments" }).getByRole("listitem").count(), 1);
      // One sign-in for all tries: every new one could push out the one in the browser.
      const elsewhere = await people.client("octocat");
      await check.eventually("the history has counted it", async () => {
        const [review] = await reviewsOf(elsewhere);
        return [review.resolved, review.dismissed];
      }, [1, 0]);

      // Who has only the link.
      const { page: stranger } = await people.visitor();
      const { page: mira } = await people.visitor({ as: "mira-k" });
      for (const [who, other] of [["a stranger", stranger], ["somebody else with an account", mira]]) {
        await other.goto(`/r/${id}`, { waitUntil: "networkidle" });
        await waitForPhase(other, "done");
        await other.waitForTimeout(500);
        const text = await allText(other);
        check.equal(`${who} sees nothing of it`, [MARKER, "Your notes", "Resolved", "Post to pull request"].filter((word) => text.includes(word)), []);
      }
      const send = await people.client("octocat");
      const places = {
        "the page, as the server sends it": (await send("GET", `/r/${id}`)).text,
        "the page for who has the link": await (await fetch(`${people.base}/r/${id}`)).text(),
        "the data of the page": await (await fetch(`${people.base}/r/${id}?_rsc=1`, { headers: { rsc: "1" } })).text(),
        "the saved run": await (await fetch(`${people.base}/api/runs/${id}`)).text(),
      };
      for (const [place, body] of Object.entries(places)) check.equal(`nothing of it is in ${place}`, [MARKER, '"resolved"', "Your notes"].filter((word) => body.includes(word)), []);

      const remove = () => again.getByRole("button", { name: /^Delete the comment “/ }).click();
      const line = () => again.getByText("Comment deleted.").count();
      await remove();
      await check.eventually("a comment can be deleted", line, 1);
      check("and is gone from the store", !people.upstash.dump().includes(MARKER));
      check.equal("the focus is on the way back", await page.evaluate(() => document.activeElement?.textContent), "Undo");
      await page.keyboard.press("Enter");
      await check.eventually("Undo puts it back", () => again.getByText(MARKER).count(), 1);
      check("in the store, too", people.upstash.dump().includes(MARKER));
      await remove();
      await check.eventually("it can be deleted for good", line, 1);
      check("and is gone again", !people.upstash.dump().includes(MARKER));
      check.equal("no problems in the browser", problems, []);
    },
  },
  {
    name: "Notes: filters, and a server that fails",
    async run({ check, people }) {
      await people.fresh("one");
      const { page } = await people.visitor({ as: "octocat" });
      await openOwnReview(people, page);
      const rows = page.locator("aside li[data-finding-id]");
      await page.getByRole("button", { name: "Post to pull request" }).waitFor();
      const all = await rows.count();
      await page.getByRole("button", { name: /^Progress/ }).click();
      await page.getByRole("menuitemcheckbox", { name: /^Open/ }).click();
      await page.keyboard.press("Escape");
      await openFinding(page, "f1");
      await page.keyboard.press("r");
      await check.eventually("resolved while only open ones are shown", async () => /Resolved/.test(await rowText(page, "f1")), true);
      check.equal("it stays until the filter changes", await rows.count(), all);

      const works = people.upstash.refuse(([name, key]) => name.toUpperCase() === "HSET" && key.includes(":triage:"));
      const note = await openFinding(page, "f2");
      await note.getByRole("button", { name: "Dismiss" }).click();
      await check.eventually("not saved: it says so", async () => plain(await note.innerText()).includes("Status not saved. Try again."), true);
      check("not saved: the finding is open again", !/Dismissed/.test(await rowText(page, "f2")));
      works();
      await note.getByRole("button", { name: "Dismiss" }).click();
      await check.eventually("the next try works", async () => /Dismissed/.test(await rowText(page, "f2")), true);
    },
  },
  {
    name: "Notes: Back, larger text, and a sign-in that ends while somebody writes",
    async run({ check, people }) {
      await people.fresh("one");
      const { page, problems } = await people.visitor({ as: "octocat" });
      await openOwnReview(people, page);
      await page.getByRole("button", { name: "Post to pull request" }).waitFor();
      const inNote = () => page.evaluate(() => document.activeElement?.closest("section[data-finding-id]")?.id ?? null);
      for (const id of ["f1", "f2"]) {
        await listRow(page, id).getByRole("link").focus();
        await page.keyboard.press("Enter");
        await check.eventually(`Enter goes to the note of ${id}`, inNote, id);
      }
      await goBack(page);
      await check.eventually("Back takes the focus along to the note before", inNote, "f1");

      // What larger text does to a page is in no test without a browser.
      const style = await page.addStyleTag({ content: "html { font-size: 200% !important }" });
      await page.waitForTimeout(200);
      const cut = () =>
        page.evaluate(() => {
          const sheet = document.querySelector("aside");
          const right = sheet.getBoundingClientRect().right + 1;
          return [...sheet.querySelectorAll("button, a, h1, p")].filter((e) => e.getClientRects().length > 0 && !e.closest(".sr-only") && e.getBoundingClientRect().right > right).map((e) => e.textContent.trim());
        });
      check.equal("text of twice the size: nothing in the sheet is cut", await cut(), []);
      await page.setViewportSize({ width: 375, height: 812 });
      await page.waitForTimeout(200);
      check.equal("nor on a phone, and the page does not scroll sideways", [await cut(), await sidewaysScroll(page)], [[], 0]);
      await style.evaluate((element) => element.remove());

      const note = await openFinding(page, "f1");
      await note.getByRole("button", { name: "Add a comment" }).click();
      await page.keyboard.type(MARKER);
      const elsewhere = await people.client("octocat");
      await elsewhere("POST", "/api/auth/sign-out", { json: { everywhere: true } });
      await page.keyboard.press("Control+Enter");
      const dialog = page.getByRole("dialog", { name: "Your sign-in has ended" });
      await dialog.waitFor();
      check.equal("the text that was not saved can be copied", await dialog.getByRole("textbox").inputValue(), MARKER);
      await dialog.getByRole("button", { name: "Close" }).click();
      await dialog.waitFor({ state: "hidden" });
      check("and is gone with the dialog", !(await page.content()).includes(MARKER));
      check.equal("no problems in the browser", problems.filter((problem) => !/status of 401/.test(problem)), []);
    },
  },
];
