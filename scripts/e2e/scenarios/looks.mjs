/** Every page in three widths and both themes: a picture, no sideways scrolling, and the accessibility rules of axe. */
import path from "node:path";

import { EXPECTED } from "../fixtures.mjs";
import { DESKTOP, PHONE, TABLET } from "../lib/browser.mjs";
import { findingAt, openFinding, openStart, reviewUrl, sidewaysScroll, STEP_TIMEOUT_MS, waitForShareId } from "../lib/ui.mjs";
import { openOwnReview } from "./notes.mjs";

const { storefront, repository, withoutPatch, platform } = EXPECTED;

const startPage = (page) => openStart(page);
const evals = (page) => page.goto("/evals", { waitUntil: "networkidle" });
const savedRun = (url, finding) => async (page, saved) => {
  if (!saved.has(url)) {
    await reviewUrl(page, url);
    saved.set(url, { id: await waitForShareId(page), finding: finding && (await findingAt(page, finding))?.id });
  }
  const { id, finding: opened } = saved.get(url);
  await page.goto(`/r/${id}${opened ? `#${opened}` : ""}`, { waitUntil: "networkidle" });
};
/** Straight after the run, with the finding that is not in the diff open. */
const freshReview = async (page) => {
  await reviewUrl(page, storefront.url);
  await waitForShareId(page);
  const log = await findingAt(page, storefront.log);
  await page.locator(`aside li[data-finding-id="${log.id}"] a`).click();
  await page.locator(`section#${log.id}`).waitFor({ timeout: STEP_TIMEOUT_MS });
};

const PAGES = {
  start: startPage,
  review: freshReview,
  share: savedRun(storefront.url, storefront.sql),
  repository: savedRun(repository.url),
  "no-patch": savedRun(withoutPatch.url),
  large: savedRun(platform.url),
  evals,
};
const SIZES = { 1440: DESKTOP, 820: TABLET, 375: PHONE };
const THEMES = ["light", "dark"];

/** A saved run looks the same to everybody, so each is made only once. */
const saved = new Map();

async function look({ check, shots, visitors, name, newVisitor, open }) {
  for (const [width, viewport] of Object.entries(SIZES)) {
    for (const theme of THEMES) {
      const { page, problems } = await newVisitor({ viewport, theme });
      await open(page);
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(300);
      const label = `${width} ${theme}`;
      await page.screenshot({ path: path.join(shots, `${name}-${width}-${theme}.png`) });
      check.equal(`${label}: the theme of the system`, await page.evaluate(() => document.documentElement.classList.contains("dark")), theme === "dark");
      const sideways = await sidewaysScroll(page);
      check(`${label}: no sideways scrolling`, sideways <= 0, `${sideways} pixels`);
      if (visitors.hasAxe) check.equal(`${label}: no violations of WCAG A and AA`, await visitors.violations(page), []);
      check.equal(`${label}: no problems in the browser`, problems, []);
      await page.context().close();
    }
  }
  const { page } = await newVisitor({ viewport: { width: 320, height: 640 } });
  await open(page);
  const sideways = await sidewaysScroll(page);
  check("320: no sideways scrolling", sideways <= 0, `${sideways} pixels`);
  await page.context().close();
  if (!visitors.hasAxe) check.skip("accessibility rules", "axe-core is not in node_modules");
}

export const LOOKS = Object.entries(PAGES).map(([name, open]) => ({
  name: `Looks: ${name}`,
  run: (context) => look({ ...context, name, open: (page) => open(page, saved) }),
}));

const goTo = (address) => (page) => page.goto(address, { waitUntil: "networkidle" });
const openNote = async (page, people) => {
  await openOwnReview(people, page);
  const { id } = await findingAt(page, storefront.log);
  await openFinding(page, id);
  await page.locator(`section#${id}`).getByRole("heading", { name: "Your notes" }).waitFor();
};
const openPostDialog = async (page, people) => {
  await openOwnReview(people, page);
  await page.getByRole("button", { name: "Post to pull request" }).click();
  await page.getByRole("dialog").getByRole("checkbox").first().waitFor();
};
const openPreview = async (page, people) => {
  await openPostDialog(page, people);
  await page.getByRole("dialog").getByRole("button", { name: "Preview", exact: true }).click();
  await page.getByRole("dialog").locator("pre").first().waitFor();
};

/** `as`: who looks. `state`: what is in the history. */
const ACCOUNT_PAGES = {
  "sign-in": { open: goTo("/sign-in?reason=denied") },
  "signed-out": { open: goTo("/reviews") },
  reviews: { as: "octocat", open: goTo("/reviews") },
  "reviews-none": { as: "octocat", state: "none", open: goTo("/reviews") },
  pulls: { as: "octocat", open: goTo("/pulls") },
  "pulls-none": { as: "newcomer", open: goTo("/pulls") },
  settings: { as: "octocat", open: goTo("/settings") },
  "start-signed-in": { as: "octocat", open: startPage },
  notes: { as: "octocat", open: openNote },
  "post-choose": { as: "octocat", open: openPostDialog },
  "post-check": { as: "octocat", open: openPreview },
};

export const ACCOUNT_LOOKS = Object.entries(ACCOUNT_PAGES).map(([name, { as, state = "typical", open }]) => ({
  name: `Looks: ${name}`,
  async run(context) {
    const { people } = context;
    await people.fresh(state);
    await look({ ...context, name, newVisitor: (options) => people.visitor({ ...options, as }), open: (page) => open(page, people) });
  },
}));
