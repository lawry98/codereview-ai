/** The address while a visitor starts a review, reads it, leaves it, comes back and reloads. */
import { EXPECTED } from "../fixtures.mjs";
import {
  goBack,
  goForward,
  openStart,
  pathOf,
  reviewUrl,
  START_TITLE,
  STEP_TIMEOUT_MS,
  submitUrl,
  waitForPhase,
  waitForShareId,
  whereIs,
} from "../lib/ui.mjs";

const { storefront, repository } = EXPECTED;

/** What `whereIs` gives on the start page, and on a review that has an address of its own. */
const START = { address: "/", screen: "start", tab: START_TITLE };
const reviewOf = (label) => (address) => ({ address, screen: "review", tab: `Review of ${label}` });
const storefrontAt = reviewOf("e2e-public/storefront#418");
const repositoryAt = reviewOf("e2e-public/storefront");

const selected = (page) => page.locator('aside li[data-finding-id] a[aria-current="true"]').getAttribute("href", { timeout: 1_000 });
const wordmark = (page) => page.getByRole("banner").getByRole("link", { name: "CodeReview AI" });
const liveDemo = (page) => page.getByRole("button", { name: /^Run live/ }).first();

const CASES = [
  {
    name: "Address: becomes the link of the review, and Back leads to the start page",
    async run({ check, newVisitor }) {
      const { page, problems } = await newVisitor();
      await openStart(page);
      const entries = await page.evaluate(() => history.length);
      await submitUrl(page, storefront.url);
      await waitForPhase(page, "done");
      const id = await waitForShareId(page);
      const review = `/r/${id}`;
      check.equal("one entry in the history for one review", (await page.evaluate(() => history.length)) - entries, 1);

      await check.eventually("the tab says what was reviewed", () => whereIs(page), storefrontAt(review));
      await page.locator('aside li[data-finding-id="f1"] a').click();
      await check.eventually("a finding is added to that address", () => pathOf(page), `${review}#f1`);
      await page.locator('aside li[data-finding-id="f2"] a').click();
      await check.eventually("and the next one", () => pathOf(page), `${review}#f2`);
      await goBack(page);
      await check.eventually("Back: the finding before", async () => [pathOf(page), await selected(page)], [`${review}#f1`, "#f1"]);
      await goForward(page);
      await check.eventually("Forward: the next one again", async () => [pathOf(page), await selected(page)], [`${review}#f2`, "#f2"]);
      await goBack(page);
      await goBack(page);
      await goBack(page);
      await check.eventually("Back from the first finding, twice: the start page", () => whereIs(page), START);
      check.equal("with the address that was entered", await page.getByLabel("GitHub pull request or repository URL").inputValue(), storefront.url);
      await goForward(page);
      await check.eventually("Forward: the review", () => whereIs(page), storefrontAt(review));

      await page.getByRole("button", { name: "New review" }).click();
      await check.eventually("New review: the start page", () => whereIs(page), START);
      await goBack(page);
      await check.eventually("Back: the review", () => whereIs(page), storefrontAt(review));
      await page.getByRole("banner").getByRole("link", { name: "Evals" }).click();
      await page.waitForURL("**/evals", { timeout: STEP_TIMEOUT_MS });
      await goBack(page);
      await check.eventually("Back from another page: the review", () => whereIs(page), storefrontAt(review));
      check.equal("no problems in the browser", problems, []);
    },
  },
  {
    name: "Address: reload",
    async run({ check, newVisitor }) {
      const { page, problems } = await newVisitor();
      await reviewUrl(page, storefront.url);
      const review = `/r/${await waitForShareId(page)}`;
      const count = () => page.locator("aside li[data-finding-id]").count();
      const before = await count();
      await page.reload({ waitUntil: "networkidle" });
      await check.eventually("the review is still there", () => whereIs(page), storefrontAt(review));
      check.equal("with all its findings", await count(), before);
      check("and its diff", (await page.locator('[data-source-kind="github"] [data-line]').count()) > 0);
      await goBack(page);
      await check.eventually("Back: the start page", () => whereIs(page), START);
      await goForward(page);
      await check.eventually("Forward: the review", () => whereIs(page), storefrontAt(review));
      await wordmark(page).click();
      await check.eventually("the name of the app leads to the start page", () => whereIs(page), START);
      check.equal("no problems in the browser", problems, []);
    },
  },
  {
    name: "Address: reload with a finding open",
    async run({ check, newVisitor }) {
      const { page, problems } = await newVisitor();
      await reviewUrl(page, storefront.url);
      const review = `/r/${await waitForShareId(page)}`;
      await page.locator('aside li[data-finding-id="f2"] a').click();
      await check.eventually("the finding is in the address", () => pathOf(page), `${review}#f2`);
      await page.reload({ waitUntil: "networkidle" });
      await check.eventually("the review is still there, with that finding", async () => [pathOf(page), await selected(page)], [`${review}#f2`, "#f2"]);
      await goBack(page);
      await check.eventually("Back: the review", () => whereIs(page), storefrontAt(review));
      await goBack(page);
      await check.eventually("Back: the start page", () => whereIs(page), START);
      await goForward(page);
      await goForward(page);
      await check.eventually("Forward, twice: the finding", async () => [pathOf(page), await selected(page)], [`${review}#f2`, "#f2"]);
      check.equal("no problems in the browser", problems, []);
    },
  },
  {
    name: "Address: the name of the app leaves a review that has just run",
    async run({ check, newVisitor, prefetch }) {
      const { page, problems } = await newVisitor();
      await page.addInitScript(() => addEventListener("pageshow", ({ persisted }) => (window.__fromCache = persisted)));
      await reviewUrl(page, repository.url);
      const review = `/r/${await waitForShareId(page)}`;
      await wordmark(page).click();
      await check.eventually("it leads to the start page", () => whereIs(page), START);
      await goBack(page);
      await check.eventually("Back: the review", () => whereIs(page), repositoryAt(review));
      await page.goto("/evals", { waitUntil: "load" });
      await goBack(page);
      await check.eventually("Back from a page that was loaded anew: the review", () => whereIs(page), repositoryAt(review));
      if (prefetch) check.equal("which the browser had kept as it was", await page.evaluate(() => window.__fromCache), true);
      check.equal("no problems in the browser", problems, []);
    },
  },
  {
    name: "Address: a second review, and back to the first",
    async run({ check, newVisitor }) {
      const { page, problems } = await newVisitor();
      await reviewUrl(page, storefront.url);
      const first = `/r/${await waitForShareId(page)}`;
      await page.getByRole("button", { name: "New review" }).click();
      await check.eventually("New review: the start page", () => whereIs(page), START);
      await submitUrl(page, repository.url);
      await waitForPhase(page, "done");
      const second = `/r/${await waitForShareId(page)}`;
      check("the second review has another address", second !== first);
      await goBack(page);
      await check.eventually("Back: the start page", () => whereIs(page), START);
      await goBack(page);
      await check.eventually("Back: the first review, although the second has taken its place", () => whereIs(page), storefrontAt(first));
      check("with its diff", (await page.locator('[data-source-kind="github"] [data-line]').count()) > 0);
      check.equal("no problems in the browser", problems, []);
    },
  },
  {
    name: "Address: examples, live and recorded",
    async run({ check, newVisitor }) {
      const { page, problems } = await newVisitor();
      await openStart(page);
      await liveDemo(page).click();
      await waitForPhase(page, "done");
      const id = await waitForShareId(page);
      check("a live run of an example gets an address of its own", !id.startsWith("demo-"), id);
      const heading = await page.getByRole("heading", { level: 1 }).innerText();
      await check.eventually("the tab has the name of the example", () => page.title(), `Review of ${heading}`);
      await goBack(page);
      await check.eventually("Back: the start page", () => whereIs(page), START);

      await page.getByRole("button", { name: /^Watch the recorded review/ }).click();
      await waitForPhase(page, "running");
      check.equal("a recording that plays keeps the address and the tab of the start page", [pathOf(page), await page.title()], ["/", START.tab]);
      await page.getByRole("button", { name: "Skip to results" }).click();
      await waitForPhase(page, "done");
      await check.eventually("after it, the address is that of the recording", () => pathOf(page).startsWith("/r/demo-"), true);
      await page.getByRole("button", { name: "Replay", exact: true }).click();
      await waitForPhase(page, "running");
      await check.eventually("Replay: that of the start page again", async () => [pathOf(page), await page.title()], ["/", START.tab]);
      check.equal("no problems in the browser", problems, []);
    },
  },
];

/** Each case twice: Next.js goes other ways through the history when what it wanted to load in advance is not there. */
export const ADDRESS = [true, false].flatMap((prefetch) =>
  CASES.map(({ name, run }) => ({
    name: prefetch ? name : `${name} (nothing loaded in advance)`,
    run: (context) => run({ ...context, prefetch, newVisitor: (options) => context.newVisitor({ ...options, prefetch }) }),
  })),
);
