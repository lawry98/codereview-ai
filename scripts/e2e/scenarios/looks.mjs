/** Every page in three widths and both themes: a picture, no sideways scrolling, and the accessibility rules of axe. */
import path from "node:path";

import { EXPECTED } from "../fixtures.mjs";
import { DESKTOP, PHONE, TABLET } from "../lib/browser.mjs";
import { findingAt, openStart, reviewUrl, sidewaysScroll, STEP_TIMEOUT_MS, waitForShareId } from "../lib/ui.mjs";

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

export const LOOKS = Object.entries(PAGES).map(([name, open]) => ({
  name: `Looks: ${name}`,
  async run({ check, newVisitor, visitors, shots }) {
    for (const [width, viewport] of Object.entries(SIZES)) {
      for (const theme of THEMES) {
        const { page, problems } = await newVisitor({ viewport, theme });
        await open(page, saved);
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
    if (!visitors.hasAxe) check.skip("accessibility rules", "axe-core is not in node_modules");
  },
}));
